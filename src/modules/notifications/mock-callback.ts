import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyPluginCallback } from 'fastify';
import { componentLogger, type Logger } from '../../platform/logging.js';
import { isValidSignature } from '../../platform/secrets/hmac.js';
import { MockCallbackHeaders } from './schemas.js';

const INVALID_SIGNATURE = { error: 'unauthorized', message: 'Unknown key or invalid signature' };

// A subscriber endpoint for DEVELOPER, DEV and SIT that checks the HMAC signature and keeps what it
// received, so that an end-to-end run can be checked without a real client. It verifies with the key's
// active secret, the one the subscription service last returned to the client.
export interface ActiveSecrets {
  activeSecret(keyId: string): Promise<string | undefined>;
}

export function mockCallbackRoutes(secrets: ActiveSecrets, logger: Logger): FastifyPluginCallback {
  const log = componentLogger(logger, 'mock_callback');
  const received: string[] = [];

  return (fastify: FastifyInstance, _options, done) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    // The signature covers the exact bytes sent, so read the body as text whatever its type.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'string' }, (_request, body, done) => done(null, body));

    app.post(
      '/mock-callback',
      { schema: { headers: MockCallbackHeaders }, config: { audit: 'exclude' } },
      async (request, reply) => {
        const keyId = request.headers['x-key-id'];
        const body = typeof request.body === 'string' ? request.body : '';
        const encoded = await secrets.activeSecret(keyId);
        if (
          encoded === undefined ||
          !isValidSignature(Buffer.from(encoded, 'base64'), body, request.headers['x-signature'])
        ) {
          log.warn({
            event: 'mock_callback.rejected',
            keyId,
            reason: encoded === undefined ? 'unknown_key' : 'bad_signature',
          });
          return reply.status(401).send(INVALID_SIGNATURE);
        }
        received.push(body);
        log.info({ event: 'mock_callback.received', keyId, total: received.length });
        return reply.status(200).send();
      },
    );

    app.get('/mock-callback/received', { config: { audit: 'exclude' } }, async (_request, reply) =>
      reply.type('application/json').send(`[${received.join(',')}]`),
    );

    app.delete('/mock-callback/received', { config: { audit: 'exclude' } }, async (_request, reply) => {
      received.length = 0;
      return reply.status(200).send();
    });
    done();
  };
}
