import type { Db } from '../../platform/db/database.js';
import type { EventTypeResponse } from './schemas.js';

export class EventTypeService {
  constructor(private readonly db: Db) {}

  async getAllEventTypes(): Promise<EventTypeResponse> {
    const rows = await this.db
      .selectFrom('event_type')
      .select(['event_name', 'display_name', 'category'])
      .orderBy('id')
      .execute();
    return {
      events: rows.map((row) => ({ eventName: row.event_name, displayName: row.display_name, category: row.category })),
    };
  }

  async eventExists(eventName: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('event_type')
      .select('id')
      .where('event_name', '=', eventName)
      .executeTakeFirst();
    return row !== undefined;
  }
}
