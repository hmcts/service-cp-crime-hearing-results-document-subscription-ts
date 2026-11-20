import { randomUUID } from 'node:crypto';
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
  async saveDocumentMapping(materialId: string, eventType: string): Promise<string> {
    const eventTypeRow = await this.db
      .selectFrom('event_type')
      .select('id')
      .where('event_name', '=', eventType)
      .executeTakeFirst();
    if (!eventTypeRow) throw new PermanentError(`Unknown event type: ${eventType}`);

    const documentId = randomUUID();
    await this.db
      .insertInto('document_mapping')
      .values({
        document_id: documentId,
        material_id: materialId,
        event_type_id: eventTypeRow.id,
        created_at: new Date(),
      })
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
