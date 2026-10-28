import type { Logger } from '../logger.js';
import type { HttpClient } from './http.js';

export const KEY_ID_HEADER = 'X-Key-Id';
export const SIGNATURE_HEADER = 'X-Signature';
// What RestTemplate sends for a String response: one entry per message converter. Kept so
// subscribers see the same request as from the Java service.
const ACCEPT = 'text/plain, application/json, application/*+json, */*';

// Posts a signed notification to a subscriber's callback URL. The body is sent exactly as signed.
export class CallbackClient {
  constructor(
    private readonly http: HttpClient,
    private readonly log: Logger,
  ) {}

  async sendNotification(url: string, keyId: string, signature: string, payloadJson: string): Promise<void> {
    this.log.info(`Sending notification to ${url}`);
    await this.http.send(
      'POST',
      url,
      { 'content-type': 'application/json', accept: ACCEPT, [KEY_ID_HEADER]: keyId, [SIGNATURE_HEADER]: signature },
      payloadJson,
    );
  }
}
