import type { HttpClient } from '../../platform/http/client.js';
import type { Logger } from '../../platform/logging.js';

export const KEY_ID_HEADER = 'X-Key-Id';
export const SIGNATURE_HEADER = 'X-Signature';

// Posts a signed notification to a subscriber's callback URL. The body is sent exactly as signed.
export class CallbackClient {
  constructor(
    private readonly http: HttpClient,
    private readonly log: Logger,
  ) {}

  async sendNotification(url: string, keyId: string, signature: string, payloadJson: string): Promise<void> {
    const target = new URL(url);
    // Origin and path only: a callback URL may carry a token in its query.
    const fields = { target: `${target.origin}${target.pathname}`, keyId };
    this.log.info({ event: 'callback.sending', ...fields });
    const statusCode = await this.http.post(
      url,
      { 'content-type': 'application/json', accept: '*/*', [KEY_ID_HEADER]: keyId, [SIGNATURE_HEADER]: signature },
      payloadJson,
    );
    this.log.info({ event: 'callback.delivered', ...fields, statusCode });
  }
}
