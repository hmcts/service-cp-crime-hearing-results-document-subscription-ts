import type { FastifyInstance } from 'fastify';

// No DELETE route reads a body. Some clients send `Content-Type: application/json` with an empty
// DELETE, which Fastify's JSON parser would refuse with 400; the body is left unread instead.
export function ignoreDeleteBodies(app: FastifyInstance): void {
  app.addHook('onRequest', (request, _reply, done) => {
    if (request.method === 'DELETE') {
      delete request.headers['content-type'];
      delete request.headers['content-length'];
      delete request.headers['transfer-encoding'];
    }
    done();
  });
}
