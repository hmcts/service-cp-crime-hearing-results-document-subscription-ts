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

  // The URL comes from Material (a pre-signed blob URL), not from the caller.
  async getDocument(contentUrl: string): Promise<Buffer> {
    return (await this.http.send('GET', contentUrl, {}, undefined, this.documentTimeoutMs)).body;
  }

  private url(materialId: string, resource: 'metadata' | 'content'): string {
    return `${this.baseUrl}${MATERIAL_PATH}/${encodeURIComponent(materialId)}/${resource}`;
  }
}
