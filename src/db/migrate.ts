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
  try {
    // Serialises concurrent pods starting at once, as Flyway does.
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY]);
    try {
      await createHistoryTable(client);
      const applied = await appliedMigrations(client);
      validate(migrations, applied);

      let installedRank = await maxInstalledRank(client);
      let count = 0;
      for (const migration of migrations) {
        if (applied.has(migration.version)) continue;
        installedRank += 1;
        await apply(client, migration, installedRank);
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
      await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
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

// Flyway's validate-on-migrate: an applied script must be unchanged and still present, and no
// earlier attempt may have failed half way.
function validate(migrations: Migration[], applied: Map<string, AppliedMigration>): void {
  const local = new Map(migrations.map((m) => [m.version, m]));
  for (const [version, row] of applied) {
    const migration = local.get(version);
    if (!row.success) throw new Error(`Migration ${version} failed previously; repair the schema history first`);
    if (!migration) throw new Error(`Applied migration ${version} is not available locally`);
    if (migration.checksum !== row.checksum) {
      throw new Error(
        `Migration checksum mismatch for version ${version}: applied ${row.checksum}, local ${migration.checksum}`,
      );
    }
  }
}

async function apply(client: PoolClient, migration: Migration, installedRank: number): Promise<void> {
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
    await client.query('ROLLBACK');
    throw new Error(`Migration ${migration.script} failed`, { cause: err });
  }
}
