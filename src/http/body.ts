import type { FastifyInstance } from 'fastify';
import { NUMBER_SOURCES } from '../validation.js';

// Request body handling: JSON only, numbers kept as their request text, DELETE bodies ignored.
export function registerBodyHandling(app: FastifyInstance): void {
  // Every request body in the API is JSON; Spring answers anything else with 415.
  app.removeContentTypeParser('text/plain');
  // Fastify's own JSON parser, plus the request text of each top-level number: Jackson reads
  // numbers from that text (an epoch-seconds timestamp keeps its nanoseconds), JSON.parse rounds.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    // parseAs: 'string' always passes a string; the Buffer case only satisfies the type.
    const text = typeof body === 'string' ? body : body.toString('utf8');
    void parseJson(request, text, (err, value) => {
      if (!err) recordNumberSources(text, value);
      done(err, value);
    });
  });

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

// Keeps the request text of each top-level number of a JSON object body (see NUMBER_SOURCES). Only
// bodies with such a number are parsed a second time.
function recordNumberSources(body: string, value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
  if (!Object.values(value).some((field) => typeof field === 'number')) return;
  const sources = new Map<object, Map<string, string>>();
  const reviver: SourceReviver = function (key, field, context) {
    if (typeof field === 'number' && context?.source !== undefined) {
      let fields = sources.get(this);
      if (!fields) sources.set(this, (fields = new Map<string, string>()));
      fields.set(key, context.source);
    }
    return field;
  };
  const root = parseWithSource(body, reviver);
  if (typeof root !== 'object' || root === null) return;
  const fields = sources.get(root);
  if (fields) Object.defineProperty(value, NUMBER_SOURCES, { value: fields });
}

// JSON.parse's reviver with the third argument Node 22 passes (the JSON.parse source text access
// proposal), which TypeScript's lib does not declare yet. A reviver with an extra optional parameter
// is assignable to the lib's two-parameter one, so no cast is needed.
type SourceReviver = (this: object, key: string, field: unknown, context?: { source?: string }) => unknown;

function parseWithSource(text: string, reviver: SourceReviver): unknown {
  return JSON.parse(text, reviver);
}
