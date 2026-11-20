import type { Readable } from 'node:stream';
import type { HttpClient } from '../../platform/http/client.js';
import type { Logger } from '../../platform/logging.js';

// Material: document metadata, the signed content URL, and the document bytes behind it.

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
  // Undefined when Material sends the document chunked.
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
    this.log.info({ event: 'material.metadata.requested', materialId });
    const text = await this.http.getText(this.url(materialId, 'metadata'), {
      [CJSCPPUID_HEADER]: this.cjscppuid,
      accept: 'application/vnd.material.query.material-metadata+json',
    });
    // Cast kept: Material's response is trusted as it stands; a missing field fails where it is used.
    return JSON.parse(text) as MaterialMetadata;
  }

  async getContentUrl(materialId: string): Promise<string> {
    return this.http.getText(this.url(materialId, 'content'), {
      [CJSCPPUID_HEADER]: this.cjscppuid,
      accept: 'application/vnd.material.query.material+json',
    });
  }

  // The URL comes from Material (a pre-signed blob URL), not from the caller. The body is returned
  // unread.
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
