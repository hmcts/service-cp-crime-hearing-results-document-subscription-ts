import { createHash } from 'node:crypto';
import { pipeline, Transform, type Readable } from 'node:stream';
import type { Db } from '../../platform/db/database.js';
import { BadGatewayError, InternalError, NotFoundError, PermanentError } from '../../platform/errors.js';
import { HttpStatusError } from '../../platform/http/client.js';
import type { Logger } from '../../platform/logging.js';
import type { MaterialClient } from './material-client.js';

// The public document id handed to subscribers maps to a Material material id.

// The document as Material sends it: streamed, with its length when Material declares one (then sent
// as Content-Length) and chunked otherwise.
export interface DocumentContent {
  body: Readable;
  length: number | undefined;
  fileName: string;
}

export class DocumentService {
  constructor(
    private readonly db: Db,
    private readonly material: MaterialClient,
    private readonly log: Logger,
    // 0: no limit.
    private readonly maxBytes = 0,
  ) {}

  // Inbound stage. An unknown event type is permanent: the queue does not retry it.
  //
  // The document id is derived from the event and its material (see documentIdFor) and inserted with
  // ON CONFLICT DO NOTHING, so a retry of the same event stores no second mapping and notifies
  // subscribers with the same id. Java stores a new random id on every attempt (MS05 review:
  // non-idempotent retries).
  async saveDocumentMapping(eventId: string, materialId: string, eventType: string): Promise<string> {
    const eventTypeRow = await this.db
      .selectFrom('event_type')
      .select('id')
      .where('event_name', '=', eventType)
      .executeTakeFirst();
    if (!eventTypeRow) throw new PermanentError(`Unknown event type: ${eventType}`);

    const documentId = documentIdFor(eventId, materialId);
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
    this.log.info({ event: 'document.mapping.saved', documentId, materialId });
    return documentId;
  }

  async getEventTypeForDocument(documentId: string): Promise<string> {
    const row = await this.db
      .selectFrom('document_mapping as dm')
      .innerJoin('event_type as et', 'et.id', 'dm.event_type_id')
      .select('et.event_name')
      .where('dm.document_id', '=', documentId)
      .executeTakeFirst();
    if (!row) throw new NotFoundError('Document not found');
    return row.event_name;
  }

  async getDocumentContent(documentId: string): Promise<DocumentContent> {
    const row = await this.db
      .selectFrom('document_mapping')
      .select('material_id')
      .where('document_id', '=', documentId)
      .executeTakeFirst();
    if (!row) throw new NotFoundError('Document not found');

    const { metadata, document } = await this.fetchFromMaterial(row.material_id);
    if (!metadata.fileName) {
      document.body.destroy();
      this.log.error({ event: 'material.metadata.incomplete', materialId: row.material_id, missing: 'fileName' });
      throw new BadGatewayError('Material returned no file name for the document');
    }
    if (document.length !== undefined && this.tooLarge(document.length)) {
      document.body.destroy();
      throw new InternalError(`Document of ${document.length} bytes is over MATERIAL_DOCUMENT_MAX_BYTES`);
    }
    // A chunked document's size is only known as it streams: the limit stops it part way (the client's
    // connection is then closed short of the end).
    const body =
      document.length === undefined && this.maxBytes > 0
        ? pipeline(document.body, this.limit(), () => undefined)
        : document.body;
    return { body, length: document.length, fileName: metadata.fileName };
  }

  // Material's own answer is never passed on: a 404 means it has no such document, anything else is
  // a 502 with this service's message (the detail is logged).
  private async fetchFromMaterial(materialId: string) {
    try {
      const [metadata, contentUrl] = await Promise.all([
        this.material.getMetadata(materialId),
        this.material.getContentUrl(materialId),
      ]);
      return { metadata, document: await this.material.openDocument(contentUrl) };
    } catch (err) {
      if (err instanceof HttpStatusError && err.statusCode === 404) {
        throw new NotFoundError('Document content not found', { cause: err });
      }
      this.log.error({ event: 'material.request.failed', materialId, err });
      throw new BadGatewayError('Could not fetch the document from Material', { cause: err });
    }
  }

  private tooLarge(length: number): boolean {
    return this.maxBytes > 0 && length > this.maxBytes;
  }

  private limit(): Transform {
    let length = 0;
    return new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        length += chunk.length;
        if (this.tooLarge(length)) callback(new Error('Document is over MATERIAL_DOCUMENT_MAX_BYTES'));
        else callback(null, chunk);
      },
    });
  }

  // Daily purge in bounded batches, each its own statement, so a backlog never loads the table into
  // memory or holds one long transaction.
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
        .returning(['document_id'])
        .execute();
      if (deleted.length === 0) return total;
      total += deleted.length;
      this.log.info({ event: 'document.purge.batch_deleted', count: deleted.length });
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
