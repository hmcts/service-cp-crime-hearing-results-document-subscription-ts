import { Kysely, PostgresDialect, type Generated } from 'kysely';
import pg from 'pg';
import type { DatabaseConfig } from '../config.js';

// Table types for the schema the Flyway migrations produce. Equivalent of the JPA entities.

export interface EventTypeTable {
  id: number;
  event_name: string;
  display_name: string;
  category: string;
}

export interface ClientTable {
  client_id: string;
  subscription_id: string;
  callback_url: string;
  created_at: Date;
  updated_at: Date;
}

export interface ClientEventsTable {
  id: Generated<number>;
  subscription_id: string;
  event_type_id: number;
}

export interface ClientHmacTable {
  id: Generated<number>;
  subscription_id: string;
  key_id: string;
}

export interface DocumentMappingTable {
  document_id: string;
  material_id: string;
  event_type_id: number;
  created_at: Date;
}

export interface Database {
  event_type: EventTypeTable;
  client: ClientTable;
  client_events: ClientEventsTable;
  client_hmac: ClientHmacTable;
  document_mapping: DocumentMappingTable;
}

export type Db = Kysely<Database>;

// client.created_at/updated_at are `timestamp` (no time zone). Hibernate reads and writes them in
// the JVM's zone, which is UTC in the container; do the same here regardless of the host's zone.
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
    // Same size and timeouts as the Java service's HikariCP pool.
    max: config.maxPoolSize,
    connectionTimeoutMillis: 30_000,
    idleTimeoutMillis: 600_000,
  });
}

export function createDb(pool: pg.Pool): Db {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
