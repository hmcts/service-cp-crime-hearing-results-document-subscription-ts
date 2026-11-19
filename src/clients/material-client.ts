import type { Readable } from 'node:stream';
import type { Logger } from '../logger.js';
import type { HttpClient } from './http.js';

// MaterialClient and MaterialDocumentClient: document metadata, the signed content URL, and the
// document bytes behind it.

const MATERIAL_PATH = '/material-query-api/query/api/rest/material/material';
const CJSCPPUID_HEADER = 'CJSCPPUID';

export interface MaterialMetadata {
  materialId: string;
  alfrescoAssetId?: string;
  fileName?: string;
  mimeType?: string;
  materialAddedDate?: string;
  externalLink?: string;
}

export interface DocumentStream {
  body: Readable;
  length: number | undefined;
}

export class MaterialClient {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string,
    private readonly cjscppuid: string,
    private readonly log: Logger,
    // The download streams a whole PDF, so it gets longer than the metadata calls.
    private readonly documentTimeoutMs?: number,
  ) {}

  async getMetadata(materialId: string): Promise<MaterialMetadata> {
    this.log.info(`Getting metadata for materialId:${materialId}`);
    const response = await this.http.send('GET', this.url(materialId, 'metadata'), {
      [CJSCPPUID_HEADER]: this.cjscppuid,
      accept: 'application/vnd.material.query.material-metadata+json',
    });
    // Cast kept: Material's response is bound as the Java MaterialClient binds it, without validation; a missing field fails where it is used, as in Java.
    return JSON.parse(response.body.toString('utf8')) as MaterialMetadata;
  }

  async getContentUrl(materialId: string): Promise<string> {
    this.log.info(`Getting content URL for materialId:${materialId}`);
    const response = await this.http.send('GET', this.url(materialId, 'content'), {
      [CJSCPPUID_HEADER]: this.cjscppuid,
      accept: 'application/vnd.material.query.material+json',
    });
    return response.body.toString('utf8');
  }

  // The URL comes from Material (a pre-signed blob URL), not from the caller. The body is returned
  // unread, with the length the response declares (undefined when it is sent chunked).
  async openDocument(contentUrl: string): Promise<DocumentStream> {
    const response = await this.http.stream(contentUrl, {}, this.documentTimeoutMs);
    const declared = response.headers['content-length'];
    const length = typeof declared === 'string' && /^\d+$/.test(declared) ? Number(declared) : undefined;
    return { body: response.body, length };
  }

  private url(materialId: string, resource: 'metadata' | 'content'): string {
    return `${this.baseUrl}${MATERIAL_PATH}/${encodeURIComponent(materialId)}/${resource}`;
  }
}
