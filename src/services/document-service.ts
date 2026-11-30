import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { MaterialClient } from '../clients/material-client.js';
import type { Db } from '../db/database.js';
import { HttpError, statusError } from '../errors.js';
import type { Logger } from '../logger.js';

// DocumentService: the public document id handed to subscribers maps to a Material material id.

// The body is streamed when Material declares its length. Java reads the whole document into a
// byte[] and sends its length as Content-Length; a response sent chunked is therefore read whole
// here too, so that the client gets the same Content-Length.
export interface DocumentContent {
  body: Readable | Buffer;
  length: number;
  fileName: string | undefined;
}

export class DocumentService {
  constructor(
    private readonly db: Db,
    private readonly material: MaterialClient,
    private readonly log: Logger,
    // 0: no limit.
    private readonly maxBytes = 0,
  ) {}

  // The document id is derived from the event and its material (see documentIdFor), so a retry of
  // the same event saves, and notifies subscribers with, the same id rather than a new one each time.
  // Java generates a random id on every attempt (MS05 review: non-idempotent retries).
  async saveDocumentMapping(eventId: string, materialId: string, eventType: string): Promise<string> {
    const eventTypeRow = await this.db
      .selectFrom('event_type')
      .select('id')
      .where('event_name', '=', eventType)
      .executeTakeFirst();
    if (!eventTypeRow) throw statusError(400, `Unknown event type: ${eventType}`);

    const documentId = documentIdFor(eventId, materialId);
    this.log.info(`saving DocumentMapping materialId:${materialId} to documentId:${documentId}`);
    await this.db
      .insertInto('document_mapping')
      .values({
        document_id: documentId,
        material_id: materialId,
        event_type_id: eventTypeRow.id,
        created_at: new Date(),
      })
      .onConflict((oc) => oc.column('document_id').doNothing())
      .execute();
    return documentId;
  }

  async getEventTypeForDocument(documentId: string): Promise<string> {
    const row = await this.db
      .selectFrom('document_mapping as dm')
      .innerJoin('event_type as et', 'et.id', 'dm.event_type_id')
      .select('et.event_name')
      .where('dm.document_id', '=', documentId)
      .executeTakeFirst();
    if (!row) throw statusError(404, `Document not found: ${documentId}`);
    return row.event_name;
  }

  async getDocumentContent(documentId: string): Promise<DocumentContent> {
    const row = await this.db
      .selectFrom('document_mapping')
      .select('material_id')
      .where('document_id', '=', documentId)
      .executeTakeFirst();
    if (!row) throw statusError(404, `Document not found: ${documentId}`);

    this.log.info(`getDocumentContent documentId:${documentId} resolved to materialId:${row.material_id}`);
    const [metadata, contentUrl] = await Promise.all([
      this.material.getMetadata(row.material_id),
      this.material.getContentUrl(row.material_id),
    ]);
    this.log.info(`fetching document bytes for materialId:${row.material_id}`);
    const document = await this.material.openDocument(contentUrl);
    if (document.length !== undefined) {
      if (this.tooLarge(document.length)) {
        document.body.destroy();
        throw this.tooLargeError();
      }
      return { body: document.body, length: document.length, fileName: metadata.fileName };
    }
    const chunks: Buffer[] = [];
    let length = 0;
    // Cast kept: Readable iterates as `any`; undici's body stream yields Buffers (no encoding is set).
    for await (const chunk of document.body as AsyncIterable<Buffer>) {
      length += chunk.length;
      if (this.tooLarge(length)) {
        document.body.destroy();
        throw this.tooLargeError();
      }
      chunks.push(chunk);
    }
    return { body: Buffer.concat(chunks, length), length, fileName: metadata.fileName };
  }

  private tooLarge(length: number): boolean {
    return this.maxBytes > 0 && length > this.maxBytes;
  }

  private tooLargeError(): HttpError {
    return new HttpError(
      500,
      `Document is larger than MATERIAL_DOCUMENT_MAX_BYTES (${this.maxBytes})`,
      'internal_error',
      'Exception',
    );
  }

  // Daily purge in bounded batches, each its own statement, so a backlog never loads the table into
  // memory or holds one long transaction (DocumentPurgeService).
  async purgeOlderThan(cutoff: Date, batchSize: number): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await this.db
        .deleteFrom('document_mapping')
        .where(
          'document_id',
          'in',
          this.db
            .selectFrom('document_mapping')
            .select('document_id')
            .where('created_at', '<', cutoff)
            .limit(batchSize),
        )
        .returning(['document_id', 'created_at'])
        .execute();
      if (deleted.length === 0) return total;
      for (const doc of deleted) {
        this.log.info(`DocumentPurge deleting documentId:${doc.document_id} createdAt:${doc.created_at.toISOString()}`);
      }
      total += deleted.length;
      this.log.info(`DocumentPurge deleted batch of ${deleted.length} documents`);
    }
  }

  async count(): Promise<number> {
    const row = await this.db
      .selectFrom('document_mapping')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }
}

// A name-based (version 5, SHA-1) UUID of the event id and the material id, in this service's own
// namespace. It is not guessable without the event id, and the download still checks that the
// caller's subscription owns the document's event type.
const DOCUMENT_ID_NAMESPACE = Buffer.from('6f0d5c2e8a4b4f1e9c3d2b7a1e5f8c40', 'hex');

export function documentIdFor(eventId: string, materialId: string): string {
  const hash = createHash('sha1').update(DOCUMENT_ID_NAMESPACE).update(`${eventId}/${materialId}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
