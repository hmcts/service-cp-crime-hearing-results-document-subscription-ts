import type { Db } from '../db/database.js';
import type { components } from '../generated/api.js';
import { sanitize, type Logger } from '../logger.js';

export type EventTypeResponse = components['schemas']['EventTypeResponse'];

export class EventTypeService {
  constructor(
    private readonly db: Db,
    private readonly log: Logger,
  ) {}

  async getAllEventTypes(): Promise<EventTypeResponse> {
    const rows = await this.db
      .selectFrom('event_type')
      .select(['event_name', 'display_name', 'category'])
      .orderBy('id')
      .execute();
    this.log.info(`getAllEventTypes returning ${rows.length} event types`);
    return {
      // Alphabetical field order, as Jackson 3 writes it.
      events: rows.map((row) => ({ category: row.category, displayName: row.display_name, eventName: row.event_name })),
    };
  }

  async eventExists(eventName: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('event_type')
      .select('id')
      .where('event_name', '=', eventName)
      .executeTakeFirst();
    const exists = row !== undefined;
    this.log.info(`eventExists eventName:${sanitize(eventName)} exists:${exists}`);
    return exists;
  }
}
