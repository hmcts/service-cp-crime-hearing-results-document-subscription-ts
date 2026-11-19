import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import type { Pool, PoolClient } from 'pg';
import type { Logger } from '../logger.js';

// Runs the Java service's Flyway migrations (db/migration/V*.sql, copied unchanged) and records them
// in Flyway's own flyway_schema_history table with Flyway's checksums. Either service can therefore
// start against a database the other one migrated, which is what a gradual cut-over needs.

const HISTORY_TABLE = 'flyway_schema_history';
const MIGRATION_FILE = /^V([\d._]+)__(.+)\.sql$/;
// Any fixed key works; it only has to be the same for every instance of this service.
const ADVISORY_LOCK_KEY = 0x68726473; // "hrds"

export interface Migration {
  version: string;
  description: string;
  script: string;
  checksum: number;
  sql: string;
}

interface AppliedMigration {
  version: string;
  checksum: number;
  success: boolean;
}

export async function loadMigrations(directory: string): Promise<Migration[]> {
  const migrations: Migration[] = [];
  for (const file of await readdir(directory)) {
    const match = MIGRATION_FILE.exec(file);
    if (!match) continue;
    const sql = await readFile(path.join(directory, file), 'utf8');
    migrations.push({
      version: match[1]!.replaceAll('_', '.'),
      description: match[2]!.replaceAll('_', ' '),
      script: file,
      checksum: flywayChecksum(sql),
      sql,
    });
  }
  return migrations.sort((a, b) => compareVersions(a.version, b.version));
}

// Flyway's checksum: CRC32 over each line's UTF-8 bytes without its line break, BOM removed,
// stored as a signed 32-bit integer.
export function flywayChecksum(sql: string): number {
  const lines = sql.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  // BufferedReader.readLine() does not return an empty last line after a trailing line break.
  if (lines.at(-1) === '') lines.pop();
  let crc = 0;
  for (const line of lines) crc = crc32(Buffer.from(line, 'utf8'), crc);
  return crc | 0;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(BigInt);
  const pb = b.split('.').map(BigInt);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0n;
    const y = pb[i] ?? 0n;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export async function migrate(pool: Pool, directory: string, log: Logger): Promise<number> {
  const migrations = await loadMigrations(directory);
  const client = await pool.connect();
  // Set when the connection can no longer be trusted, so that it is closed rather than pooled.
  let broken: Error | undefined;
  try {
    // Serialises concurrent pods starting at once, as Flyway does.
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    try {
      if (!(await historyTableExists(client))) {
        // spring.flyway.baseline-on-migrate=true: a schema that already has objects but no history
        // is baselined at version 1 (every migration here is above it, so all of them still run).
        const empty = await schemaIsEmpty(client);
        await createHistoryTable(client);
        if (!empty) {
          await insertBaseline(client);
          log.info('Successfully baselined schema with version: 1');
        }
      }
      const applied = await appliedMigrations(client);
      validate(migrations, applied);

      let installedRank = await maxInstalledRank(client);
      let count = 0;
      for (const migration of migrations) {
        if (applied.has(migration.version)) continue;
        installedRank += 1;
        await apply(client, migration, installedRank, log);
        log.info(`Migrating schema to version "${migration.version} - ${migration.description}"`);
        count += 1;
      }
      log.info(
        count === 0
          ? `Schema is up to date. No migration necessary (${migrations.length} migrations).`
          : `Successfully applied ${count} migrations.`,
      );
      return count;
    } finally {
      // A failed unlock must not hide why the migrations failed. The connection is then closed,
      // which releases the session's lock.
      await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch((err: unknown) => {
        broken = err instanceof Error ? err : new Error(String(err));
        log.error({ err }, 'Could not release the migration lock; closing the connection');
      });
    }
  } finally {
    client.release(broken);
  }
}

async function historyTableExists(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ exists: boolean }>(
    `SELECT to_regclass('${HISTORY_TABLE}') IS NOT NULL AS exists`,
  );
  return rows[0]!.exists;
}

// Flyway's test for an empty Postgres schema: no tables, views, sequences, types or functions of its
// own (objects that belong to an extension do not count).
async function schemaIsEmpty(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ exists: boolean }>(`
    SELECT EXISTS (
      SELECT c.oid FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_depend d ON d.objid = c.oid AND d.deptype = 'e'
       WHERE n.nspname = current_schema() AND d.objid IS NULL AND c.relkind IN ('r', 'v', 'm', 'S', 'p', 'f')
      UNION ALL
      SELECT t.oid FROM pg_catalog.pg_type t
        JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        LEFT JOIN pg_catalog.pg_depend d ON d.objid = t.oid AND d.deptype = 'e'
       WHERE n.nspname = current_schema() AND d.objid IS NULL AND t.typtype IN ('e', 'd')
      UNION ALL
      SELECT p.oid FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        LEFT JOIN pg_catalog.pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
       WHERE n.nspname = current_schema() AND d.objid IS NULL
    ) AS exists`);
  return !rows[0]!.exists;
}

async function insertBaseline(client: PoolClient): Promise<void> {
  await client.query(
    `INSERT INTO ${HISTORY_TABLE}
       (installed_rank, version, description, type, script, checksum, installed_by, execution_time, success)
     VALUES (1, '1', '<< Flyway Baseline >>', 'BASELINE', '<< Flyway Baseline >>', NULL, current_user, 0, true)`,
  );
}

async function createHistoryTable(client: PoolClient): Promise<void> {
  // Flyway's own DDL for Postgres.
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${HISTORY_TABLE} (
      installed_rank INT NOT NULL CONSTRAINT ${HISTORY_TABLE}_pk PRIMARY KEY,
      version VARCHAR(50),
      description VARCHAR(200) NOT NULL,
      type VARCHAR(20) NOT NULL,
      script VARCHAR(1000) NOT NULL,
      checksum INTEGER,
      installed_by VARCHAR(100) NOT NULL,
      installed_on TIMESTAMP NOT NULL DEFAULT now(),
      execution_time INTEGER NOT NULL,
      success BOOLEAN NOT NULL
    )`);
  await client.query(`CREATE INDEX IF NOT EXISTS ${HISTORY_TABLE}_s_idx ON ${HISTORY_TABLE} (success)`);
}

async function appliedMigrations(client: PoolClient): Promise<Map<string, AppliedMigration>> {
  const { rows } = await client.query<AppliedMigration>(
    `SELECT version, checksum, success FROM ${HISTORY_TABLE} WHERE version IS NOT NULL AND type = 'SQL'`,
  );
  return new Map(rows.map((row) => [row.version, row]));
}

async function maxInstalledRank(client: PoolClient): Promise<number> {
  const { rows } = await client.query<{ max: number | null }>(
    `SELECT max(installed_rank) AS max FROM ${HISTORY_TABLE}`,
  );
  return rows[0]?.max ?? 0;
}

// Flyway's validate-on-migrate with the service's settings (outOfOrder false, ignoreMigrationPatterns
// "*:future"): an applied script must be unchanged and still present unless it is newer than every
// local one (a newer release ran first, as in a rollback), no earlier attempt may have failed half
// way, and a pending script may not be older than the newest applied one.
function validate(migrations: Migration[], applied: Map<string, AppliedMigration>): void {
  const local = new Map(migrations.map((m) => [m.version, m]));
  const newestLocal = migrations.at(-1)?.version ?? '0';
  const newestApplied = [...applied.keys()].sort(compareVersions).at(-1);
  const problems: string[] = [];
  for (const [version, row] of applied) {
    const migration = local.get(version);
    if (!row.success) throw new Error(`Migration ${version} failed previously; repair the schema history first`);
    if (!migration) {
      if (compareVersions(version, newestLocal) < 0) {
        problems.push(`Detected applied migration not resolved locally: ${version}.`);
      }
      continue;
    }
    if (migration.checksum !== row.checksum) {
      problems.push(
        `Migration checksum mismatch for migration version ${version}\n-> Applied to database : ${row.checksum}\n-> Resolved locally    : ${migration.checksum}`,
      );
    }
  }
  for (const migration of migrations) {
    if (!applied.has(migration.version) && newestApplied && compareVersions(migration.version, newestApplied) < 0) {
      problems.push(`Detected resolved migration not applied to database: ${migration.version}.`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Validate failed: Migrations have failed validation\n${problems.join('\n')}`);
  }
}

async function apply(client: PoolClient, migration: Migration, installedRank: number, log: Logger): Promise<void> {
  const started = Date.now();
  await client.query('BEGIN');
  try {
    await client.query(migration.sql);
    await client.query(
      `INSERT INTO ${HISTORY_TABLE}
         (installed_rank, version, description, type, script, checksum, installed_by, execution_time, success)
       VALUES ($1, $2, $3, 'SQL', $4, $5, current_user, $6, true)`,
      [
        installedRank,
        migration.version,
        migration.description,
        migration.script,
        migration.checksum,
        Date.now() - started,
      ],
    );
    await client.query('COMMIT');
  } catch (err) {
    // If the ROLLBACK fails too (the connection is gone, say), it is logged and the migration's own
    // error is still the one thrown.
    await client.query('ROLLBACK').catch((rollbackErr: unknown) => {
      log.error({ err: rollbackErr }, `Rollback of migration ${migration.script} failed`);
    });
    throw new Error(`Migration ${migration.script} failed`, { cause: err });
  }
}
