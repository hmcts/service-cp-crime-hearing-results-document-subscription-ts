import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDb, createPool, type Db } from '../../src/platform/db/database.js';
import { migrate } from '../../src/platform/db/migrate.js';
import { silentLogger } from './logging.js';

// A freshly migrated database per test file, on the Postgres given by TEST_DATABASE_URL
// (default: the local stack's, see stack/up.sh).
const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5433/postgres';

export interface TestDatabase {
  db: Db;
  pool: pg.Pool;
  name: string;
  url: string;
  drop(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const database = await createBareDatabase();
  await migrate(database.pool, 'db/migration', silentLogger());
  return database;
}

// An empty database, not migrated.
export async function createBareDatabase(): Promise<TestDatabase> {
  const name = `hrds_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const pool = createPool({
    connectionString: url.toString(),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    maxPoolSize: 4,
  });
  const db = createDb(pool);

  return {
    db,
    pool,
    name,
    url: url.toString(),
    async drop() {
      // The pool, not db.destroy(): Kysely ends the pool only once it has run a query itself.
      await pool.end();
      const client = new pg.Client({ connectionString: ADMIN_URL });
      await client.connect();
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await client.end();
    },
  };
}
