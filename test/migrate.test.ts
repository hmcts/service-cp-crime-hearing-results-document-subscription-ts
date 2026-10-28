import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareVersions, flywayChecksum, loadMigrations, migrate } from '../src/db/migrate.js';
import { createTestDatabase, type TestDatabase } from './helpers/db.js';
import { silentLogger } from './helpers/logging.js';

// flyway_schema_history.checksum as written by the Java service's Flyway for each script.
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
    expect(rows).toHaveLength(16);
    expect(rows.every((row) => row.type === 'SQL' && row.success)).toBe(true);
    expect(rows[4]!.checksum).toBe(FLYWAY_CHECKSUMS['1.005']);
    expect(await migrate(database.pool, 'db/migration', silentLogger())).toBe(0);
  });

  it('refuses to start when an applied script has changed', async () => {
    await database.pool.query("UPDATE flyway_schema_history SET checksum = 1 WHERE version = '1.003'");
    try {
      await expect(migrate(database.pool, 'db/migration', silentLogger())).rejects.toThrow(
        /checksum mismatch for version 1.003/,
      );
    } finally {
      await database.pool.query(
        `UPDATE flyway_schema_history SET checksum = ${FLYWAY_CHECKSUMS['1.003']} WHERE version = '1.003'`,
      );
    }
  });
});
