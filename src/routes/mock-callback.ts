import type { FastifyInstance, FastifyPluginCallback } from 'fastify';
import { KEY_ID_HEADER, SIGNATURE_HEADER } from '../clients/callback-client.js';
import { HttpError } from '../errors.js';
import { isValidSignature } from '../hmac.js';
import { namedLogger, type Logger } from '../logger.js';
import type { SecretStore } from '../secret-store.js';

// MockCallbackController: a subscriber endpoint for DEVELOPER, DEV and SIT that checks the HMAC
// signature and keeps what it received, so an end-to-end run can be checked without a real client.
export function mockCallbackRoutes(secrets: SecretStore, logger: Logger): FastifyPluginCallback {
  const log = namedLogger(logger, 'MockCallbackController');
  const received: string[] = [];

  return (app: FastifyInstance, _options, done) => {
    // The signature covers the exact bytes sent, so read the body as text whatever its type.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'string' }, (_request, body, done) => done(null, body));

    app.post('/mock-callback', { config: { audit: 'exclude' } }, async (request, reply) => {
      const keyId = requiredHeader(request.headers, KEY_ID_HEADER);
      const signature = requiredHeader(request.headers, SIGNATURE_HEADER);
      const body = typeof request.body === 'string' ? request.body : '';
      log.info(`Received mock callback for keyId:${keyId}`);
      const encoded = await secrets.getSecret(keyId);
      if (encoded === undefined) {
        log.warn(`No secret found for keyId:${keyId}`);
        return reply.status(401).send();
      }
      if (!isValidSignature(Buffer.from(encoded, 'base64'), body, signature)) {
        log.warn(`Signature validation failed for keyId:${keyId}`);
        return reply.status(401).send();
      }
      received.push(body);
      log.info(`Signature validated successfully for keyId:${keyId} total received:${received.length}`);
      return reply.status(200).send();
    });

    app.get('/mock-callback/received', { config: { audit: 'exclude' } }, async (_request, reply) => {
      log.info(`Returning ${received.length} received callbacks`);
      return reply.type('application/json').send(`[${received.join(',')}]`);
    });

    app.delete('/mock-callback/received', { config: { audit: 'exclude' } }, async (_request, reply) => {
      received.length = 0;
      log.info('Cleared received callbacks');
      return reply.status(200).send();
    });
    done();
  };
}

// A missing @RequestHeader reaches the Java catch-all handler, hence 500 rather than 400.
function requiredHeader(headers: Record<string, string | string[] | undefined>, name: string): string {
  const value = headers[name.toLowerCase()];
  const text = Array.isArray(value) ? value[0] : value;
  if (text === undefined) {
    throw new HttpError(
      500,
      `Required request header '${name}' for method parameter type String is not present`,
      'internal_error',
      'Exception',
    );
  }
  return text;
}
