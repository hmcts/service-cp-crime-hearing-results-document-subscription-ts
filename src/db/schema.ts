import type { ColumnType, Generated } from 'kysely';

// Table types for the schema the Flyway migrations produce. Equivalent of the JPA entities.

export interface EventTypeTable {
  id: number;
  event_name: string;
  display_name: string;
  category: string;
}

// `timestamp` (no time zone): read as Postgres's text, written as a Date. See the type parser in database.ts.
export type Timestamp = ColumnType<string, Date, Date>;

export interface ClientTable {
  client_id: string;
  subscription_id: string;
  callback_url: string;
  created_at: Timestamp;
  updated_at: Timestamp;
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
