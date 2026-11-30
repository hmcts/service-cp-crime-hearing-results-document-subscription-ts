import type { FastifyInstance } from 'fastify';

// Request body handling: JSON only (Fastify's parser), DELETE bodies ignored.
export function registerBodyHandling(app: FastifyInstance): void {
  // Every request body in the API is JSON; Spring answers anything else with 415.
  app.removeContentTypeParser('text/plain');
  // No DELETE handler reads a body, and Spring ignores one (a DELETE with Content-Type:
  // application/json and no body is a 204 in Java). Fastify would parse it, so it is left unread.
  app.addHook('onRequest', (request, _reply, done) => {
    if (request.method === 'DELETE') {
      delete request.headers['content-type'];
      delete request.headers['content-length'];
      delete request.headers['transfer-encoding'];
    }
    done();
  });
}
