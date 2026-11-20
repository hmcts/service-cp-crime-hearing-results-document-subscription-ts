import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DatabaseConfig } from '../../config.js';
import type { Database } from './schema.js';

// How long to wait for a connection, and how long an idle one is kept.
const CONNECTION_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 600_000;

// The connection pool and the Kysely instance over it. The table types are in schema.ts.

export type Db = Kysely<Database>;

// client.created_at/updated_at are `timestamp` (no time zone) holding UTC, which is how the Java
// service writes them too. Read and written as UTC whatever the host's zone.
pg.types.setTypeParser(pg.types.builtins.TIMESTAMP, (value) => new Date(`${value.replace(' ', 'T')}Z`));
pg.defaults.parseInputDatesAsUTC = true;

export function createPool(config: DatabaseConfig): pg.Pool {
  // Credentials go into the URL: node-postgres lets values parsed from connectionString (even
  // absent ones) override separate user/password options.
  const url = new URL(config.connectionString);
  url.username = encodeURIComponent(config.user);
  url.password = encodeURIComponent(config.password);
  return new pg.Pool({
    connectionString: url.toString(),
    max: config.maxPoolSize,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
  });
}

export function createDb(pool: pg.Pool): Db {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
