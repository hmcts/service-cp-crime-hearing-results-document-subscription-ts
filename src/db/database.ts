import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DatabaseConfig } from '../config.js';
import type { Database } from './schema.js';

// HikariCP's defaults, which the Java service does not change: connectionTimeout 30 s, idleTimeout 10 min.
const CONNECTION_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 600_000;

// The connection pool and the Kysely instance over it. The table types are in schema.ts.

export type Db = Kysely<Database>;

// client.created_at/updated_at are `timestamp` (no time zone). Hibernate reads and writes them in
// the JVM's zone, which is UTC in the container; do the same here regardless of the host's zone.
// They are read as text, not Date, to keep the microseconds the Java service writes and returns.
pg.types.setTypeParser(pg.types.builtins.TIMESTAMP, (value) => value);
pg.defaults.parseInputDatesAsUTC = true;

export function createPool(config: DatabaseConfig): pg.Pool {
  // Credentials go into the URL: node-postgres lets values parsed from connectionString (even
  // absent ones) override separate user/password options.
  const url = new URL(config.connectionString);
  url.username = encodeURIComponent(config.user);
  url.password = encodeURIComponent(config.password);
  return new pg.Pool({
    connectionString: url.toString(),
    // Same size and timeouts as the Java service's HikariCP pool.
    max: config.maxPoolSize,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
  });
}

export function createDb(pool: pg.Pool): Db {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
