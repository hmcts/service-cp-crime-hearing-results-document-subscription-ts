import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareVersions, flywayChecksum, loadMigrations, migrate } from '../../src/platform/db/migrate.js';
import { createBareDatabase, createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { capturingLogger, silentLogger } from '../helpers/logging.js';

// flyway_schema_history.checksum as written by the Java service's Flyway for each script (1.001-1.016).
const FLYWAY_CHECKSUMS: Record<string, number> = {
  '1.001': 778021759,
  '1.002': -1571664313,
  '1.003': -1733772132,
  '1.004': -420735870,
  '1.005': 927540518,
  '1.006': 437850215,
  '1.007': -2076389298,
  '1.008': 216562017,
  '1.009': -1874368467,
  '1.010': 1536685218,
  '1.011': 1385313237,
  '1.012': -1078916925,
  '1.013': 1560353451,
  '1.014': -1169653709,
  '1.015': 1325181733,
  '1.016': -619544841,
  // This port's own migration (client_hmac.secret_version); the Java service does not have it, so this
  // value is this implementation's, computed the same way.
  '1.017': -94757842,
};

describe('Flyway compatibility', () => {
  it('computes the same checksum as Flyway for every migration', async () => {
    const migrations = await loadMigrations('db/migration');
    expect(Object.fromEntries(migrations.map((m) => [m.version, m.checksum]))).toEqual(FLYWAY_CHECKSUMS);
  });

  it('derives version and description from the file name, as Flyway does', async () => {
    const [first] = await loadMigrations('db/migration');
    expect(first).toMatchObject({
      version: '1.001',
      description: 'subscription schema',
      script: 'V1.001__subscription_schema.sql',
    });
  });

  it('ignores line endings and a byte order mark', () => {
    expect(flywayChecksum('a\r\nb\r\n')).toBe(flywayChecksum('a\nb'));
    expect(flywayChecksum('﻿a\nb')).toBe(flywayChecksum('a\nb'));
  });

  it('orders versions numerically', () => {
    expect(['1.10', '1.9', '1.001', '2'].sort(compareVersions)).toEqual(['1.001', '1.9', '1.10', '2']);
  });
});

describe('migrate', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(() => database.drop());

  it('records Flyway history and does nothing on a second run', async () => {
    const { rows } = await database.pool.query<{ version: string; checksum: number; type: string; success: boolean }>(
      'SELECT version, checksum, type, success FROM flyway_schema_history ORDER BY installed_rank',
    );
    expect(rows).toHaveLength(17);
    expect(rows.every((row) => row.type === 'SQL' && row.success)).toBe(true);
    expect(rows[4]!.checksum).toBe(FLYWAY_CHECKSUMS['1.005']);
    expect(await migrate(database.pool, 'db/migration', silentLogger())).toBe(0);
  });

  it('refuses to start when an applied script has changed', async () => {
    await database.pool.query("UPDATE flyway_schema_history SET checksum = 1 WHERE version = '1.003'");
    try {
      await expect(migrate(database.pool, 'db/migration', silentLogger())).rejects.toThrow(
        /checksum mismatch for migration version 1.003/,
      );
    } finally {
      await database.pool.query(
        `UPDATE flyway_schema_history SET checksum = ${FLYWAY_CHECKSUMS['1.003']} WHERE version = '1.003'`,
      );
    }
  });
});

// Flyway as the Java service configures it (baseline-on-migrate, default validation), checked by
// starting the Java image against the same database states.
describe('migrate like Flyway', () => {
  let database: TestDatabase;
  beforeEach(async () => {
    database = await createBareDatabase();
  });
  afterEach(() => database.drop());

  const history = async () =>
    (
      await database.pool.query<{ installed_rank: number; version: string; type: string }>(
        'SELECT installed_rank, version, type FROM flyway_schema_history ORDER BY installed_rank',
      )
    ).rows;

  it('baselines a schema that has objects but no history, then applies every migration', async () => {
    await database.pool.query('CREATE TABLE unrelated (id int)');
    expect(await migrate(database.pool, 'db/migration', silentLogger())).toBe(17);
    const rows = await history();
    expect(rows[0]).toEqual({ installed_rank: 1, version: '1', type: 'BASELINE' });
    expect(rows[1]).toEqual({ installed_rank: 2, version: '1.001', type: 'SQL' });
    expect(rows).toHaveLength(18);
  });

  it('does not baseline a schema whose only objects belong to an extension', async () => {
    await database.pool.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    await migrate(database.pool, 'db/migration', silentLogger());
    expect((await history())[0]).toEqual({ installed_rank: 1, version: '1.001', type: 'SQL' });
  });

  it('ignores a migration applied by a newer release', async () => {
    await migrate(database.pool, 'db/migration', silentLogger());
    await database.pool.query(
      `INSERT INTO flyway_schema_history VALUES (99, '1.099', 'future', 'SQL', 'V1.099__future.sql', 1, 'x', now(), 1, true)`,
    );
    expect(await migrate(database.pool, 'db/migration', silentLogger())).toBe(0);
  });

  it('refuses a pending migration older than the newest applied one', async () => {
    await migrate(database.pool, 'db/migration', silentLogger());
    await database.pool.query("DELETE FROM flyway_schema_history WHERE version = '1.015'");
    await expect(migrate(database.pool, 'db/migration', silentLogger())).rejects.toThrow(
      'Detected resolved migration not applied to database: 1.015.',
    );
  });

  it('refuses an applied migration that is missing locally and not newer than every local one', async () => {
    await migrate(database.pool, 'db/migration', silentLogger());
    await database.pool.query(
      `INSERT INTO flyway_schema_history VALUES (99, '1.010.5', 'gone', 'SQL', 'V1.010.5__gone.sql', 1, 'x', now(), 1, true)`,
    );
    await expect(migrate(database.pool, 'db/migration', silentLogger())).rejects.toThrow(
      'Detected applied migration not resolved locally: 1.010.5.',
    );
  });
});

// Review item 22: a ROLLBACK or unlock that fails after a migration has failed is logged, and the
// migration's own error is the one thrown.
describe('a failed migration whose cleanup fails too', () => {
  let database: TestDatabase;
  let directory: string;
  beforeEach(async () => {
    database = await createBareDatabase();
    directory = await mkdtemp(path.join(tmpdir(), 'hrds-migrations-'));
    await writeFile(path.join(directory, 'V1__ok.sql'), 'CREATE TABLE a (id int);\n');
    await writeFile(path.join(directory, 'V2__bad.sql'), 'CREATE TABLE b (id nosuchtype);\n');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
    await database.drop();
  });

  // The pool hands out its real client, with the given statements made to fail.
  function failing(...statements: string[]): () => boolean {
    const connect = database.pool.connect.bind(database.pool);
    let destroyed = false;
    const connectFailing = async () => {
      const client = await connect();
      // eslint-disable-next-line @typescript-eslint/unbound-method -- put back on the same client below
      const original = client.query;
      const query = client.query.bind(client) as (text: string, values?: unknown[]) => Promise<unknown>;
      const release = client.release.bind(client);
      const failed = (text: string) => statements.find((statement) => text.startsWith(statement));
      Object.assign(client, {
        query: (text: string, values?: unknown[]) => {
          const statement = failed(text);
          return statement ? Promise.reject(new Error(`${statement} failed: connection lost`)) : query(text, values);
        },
        // Back to the real query() before the pool hands the client out again.
        release: (err?: Error | boolean) => {
          destroyed = Boolean(err);
          Object.assign(client, { query: original });
          release(err);
        },
      });
      return client;
    };
    vi.spyOn(database.pool, 'connect').mockImplementationOnce(() => connectFailing() as never);
    return () => destroyed;
  }

  it('throws the migration error when the ROLLBACK fails, and logs the ROLLBACK failure', async () => {
    failing('ROLLBACK');
    const { logger, lines } = capturingLogger();
    const error = (await migrate(database.pool, directory, logger).catch((err: unknown) => err)) as Error;
    expect(error).toMatchObject({ message: 'Migration V2__bad.sql failed' });
    expect((error.cause as Error).message).toContain('type "nosuchtype" does not exist');
    expect(lines().find((line) => line.level === 'error')).toMatchObject({
      event: 'db.migration.rollback_failed',
      script: 'V2__bad.sql',
      err: { message: 'ROLLBACK failed: connection lost' },
    });
  });

  it('throws the migration error when the unlock fails too, and closes the connection', async () => {
    const destroyed = failing('ROLLBACK', 'SELECT pg_advisory_unlock');
    const { logger, lines } = capturingLogger();
    await expect(migrate(database.pool, directory, logger)).rejects.toThrow('Migration V2__bad.sql failed');
    expect(
      lines()
        .filter((line) => line.level === 'error')
        .map((line) => line.event),
    ).toEqual(['db.migration.rollback_failed', 'db.migration.unlock_failed']);
    expect(destroyed()).toBe(true);
  });

  it('pools the connection again after a clean failure', async () => {
    const destroyed = failing();
    await expect(migrate(database.pool, directory, silentLogger())).rejects.toThrow('Migration V2__bad.sql failed');
    expect(destroyed()).toBe(false);
    const { rows } = await database.pool.query<{ version: string }>('SELECT version FROM flyway_schema_history');
    expect(rows.map((row) => row.version)).toEqual(['1']);
  });
});
