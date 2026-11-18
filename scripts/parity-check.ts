// Runs the same API scenario against the Java service and the TypeScript port and compares every
// response (status, content type, the WWW-Authenticate, X-Correlation-Id and Content-Disposition
// headers, normalised body; Content-Length and the bytes' SHA-256 for a document download) and every
// audit message each one published to Artemis. The summary counts each request and the audit
// stream as one check each.
//
//   JAVA_URL=http://localhost:4551 TS_URL=http://localhost:4552 \
//   JAVA_DB=postgresql://postgres:postgres@localhost:5433/appdb_java \
//   TS_DB=postgresql://postgres:postgres@localhost:5433/appdb_ts \
//   npx tsx scripts/parity-check.ts
//
// Both services must run with AUTH_MODE=OFF and auditing on; stack/up.sh starts what they need. So
// the auth cases are those of the unverified mode; enforced token validation is not compared.
// Subscription state is cleared in both databases first. Exits 1 on any difference.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import rhea, { type EventContext } from 'rhea';

const JAVA_URL = process.env.JAVA_URL ?? 'http://localhost:4551';
const TS_URL = process.env.TS_URL ?? 'http://localhost:4552';
const JAVA_DB = process.env.JAVA_DB ?? 'postgresql://postgres:postgres@localhost:5433/appdb_java';
const TS_DB = process.env.TS_DB ?? 'postgresql://postgres:postgres@localhost:5433/appdb_ts';
const INCLUDE_QUEUE = process.env.PARITY_QUEUE === 'true';

const CLIENT_A = '11111111-1111-1111-1111-111111111111';
const CLIENT_B = '22222222-2222-2222-2222-222222222222';
const CORRELATION_ID = 'c0ffee00-0000-4000-8000-00000000000a';
// Documents seeded in both databases (WEE_Remand), whose material ids WireMock serves with a
// declared Content-Length (a1) and chunked (a2): stack/wiremock/mappings/material-download-mapping.json.
const DOCUMENTS = {
  declared: { documentId: 'd0c00000-0000-4000-8000-0000000000d1', materialId: 'd0c00000-0000-4000-8000-0000000000a1' },
  chunked: { documentId: 'd0c00000-0000-4000-8000-0000000000d2', materialId: 'd0c00000-0000-4000-8000-0000000000a2' },
};

type Compare = 'exact' | 'message-parts' | 'message-prefix' | 'event-types-unordered';

interface Case {
  name: string;
  method?: string;
  path: (ids: Ids) => string;
  token?: string | null;
  headers?: Record<string, string>;
  body?: object | string | null | ((ids: Ids) => unknown);
  rawBody?: string;
  compare?: Compare;
  capture?: (body: Record<string, unknown>, ids: Ids) => void;
  // A document download: the body is compared by its SHA-256, and Content-Length is compared too.
  binary?: boolean;
}

interface Ids {
  subscriptionId?: string;
  keyId?: string;
  otherSubscriptionId?: string;
}

interface Result {
  status: number;
  contentType: string;
  headers: Record<string, string>;
  body: string;
}

const token = (claims: Record<string, unknown>) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.c2ln`;
};
const A = `Bearer ${token({ azp: CLIENT_A, roles: ['app.read'] })}`;
const B = `Bearer ${token({ azp: CLIENT_B, roles: ['app.read'] })}`;
const SUB = (ids: Ids) => `/client-subscriptions/${ids.subscriptionId}`;
const valid = {
  notificationEndpoint: { callbackUrl: 'https://client.example.org/events' },
  eventTypes: ['WEE_Remand', 'PRISON_COURT_REGISTER_GENERATED'],
};
const event = {
  eventId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  materialId: '6c198796-08bb-4803-b456-fa0c29ca6021',
  hearingId: '7f3b0726-ab6e-8579-2bb4-dd0870bcbf5a',
  eventType: 'PRISON_COURT_REGISTER_GENERATED',
  timestamp: '2024-01-15T10:30:00Z',
  defendant: {
    masterDefendantId: '8b8f1c3a-9a41-4f0f-b8a0-1c23d9e8a111',
    name: 'John Doe',
    custodyEstablishmentDetails: { emailAddress: 'prison@example.com' },
    cases: [{ urn: 'CT98KRYCAP' }],
  },
};

const CASES: Case[] = [
  { name: 'root', path: () => '/', token: null },
  { name: 'health', path: () => '/actuator/health', token: null },
  {
    name: 'event types',
    path: () => '/event-types',
    compare: 'event-types-unordered',
    headers: { 'X-Correlation-Id': CORRELATION_ID },
  },
  { name: 'no token', path: () => '/event-types', token: null },
  { name: 'basic scheme', path: () => '/event-types', token: 'Basic abc' },
  { name: 'empty bearer', path: () => '/event-types', token: 'Bearer ' },
  { name: 'malformed token', path: () => '/event-types', token: 'Bearer not-a-jwt' },
  { name: 'token without azp', path: () => '/event-types', token: `Bearer ${token({ roles: ['app.read'] })}` },
  { name: 'azp not a uuid', path: () => '/event-types', token: `Bearer ${token({ azp: 'app' })}` },
  { name: 'unknown path', path: () => '/nope' },
  { name: 'invalid correlation id (audited)', path: () => '/event-types', headers: { 'X-Correlation-Id': 'zzz' } },
  {
    name: 'create',
    method: 'POST',
    path: () => '/client-subscriptions',
    body: valid,
    headers: { 'X-Correlation-Id': CORRELATION_ID, CJSCPPUID: 'user-1' },
    capture: (body, ids) => {
      ids.subscriptionId = body.clientSubscriptionId as string;
      ids.keyId = (body.hmac as { keyId: string }).keyId;
    },
  },
  { name: 'create duplicate', method: 'POST', path: () => '/client-subscriptions', body: valid },
  {
    name: 'create for client B',
    method: 'POST',
    path: () => '/client-subscriptions',
    token: B,
    body: { ...valid, eventTypes: ['WEE_Detention'] },
    capture: (body, ids) => (ids.otherSubscriptionId = body.clientSubscriptionId as string),
  },
  {
    name: 'create: no endpoint',
    method: 'POST',
    path: () => '/client-subscriptions',
    token: `Bearer ${token({ azp: '33333333-3333-3333-3333-333333333333' })}`,
    body: { eventTypes: ['WEE_Remand'] },
  },
  {
    name: 'create: http URL',
    method: 'POST',
    path: () => '/client-subscriptions',
    token: `Bearer ${token({ azp: '33333333-3333-3333-3333-333333333333' })}`,
    body: { ...valid, notificationEndpoint: { callbackUrl: 'http://x' } },
  },
  {
    name: 'create: empty event types',
    method: 'POST',
    path: () => '/client-subscriptions',
    token: `Bearer ${token({ azp: '33333333-3333-3333-3333-333333333333' })}`,
    body: { ...valid, eventTypes: [] },
  },
  {
    name: 'create: absent event types',
    method: 'POST',
    path: () => '/client-subscriptions',
    token: `Bearer ${token({ azp: '33333333-3333-3333-3333-333333333333' })}`,
    body: { notificationEndpoint: valid.notificationEndpoint },
  },
  {
    name: 'create: null event types',
    method: 'POST',
    path: () => '/client-subscriptions',
    token: `Bearer ${token({ azp: '33333333-3333-3333-3333-333333333333' })}`,
    body: { ...valid, eventTypes: null },
  },
  {
    name: 'create: two errors',
    method: 'POST',
    path: () => '/client-subscriptions',
    token: `Bearer ${token({ azp: '33333333-3333-3333-3333-333333333333' })}`,
    body: { notificationEndpoint: { callbackUrl: 'ftp://x' }, eventTypes: [] },
    compare: 'message-parts',
  },
  {
    name: 'create: unknown event types',
    method: 'POST',
    path: () => '/client-subscriptions',
    token: `Bearer ${token({ azp: '33333333-3333-3333-3333-333333333333' })}`,
    body: { ...valid, eventTypes: ['ZZZ', 'AAA', 'WEE_Remand'] },
  },
  {
    name: 'create: malformed JSON',
    method: 'POST',
    path: () => '/client-subscriptions',
    rawBody: '{oops',
    compare: 'message-prefix',
  },
  {
    name: 'create: no body',
    method: 'POST',
    path: () => '/client-subscriptions',
    rawBody: '',
    compare: 'message-prefix',
  },
  {
    name: 'create: text/plain',
    method: 'POST',
    path: () => '/client-subscriptions',
    rawBody: 'x',
    headers: { 'Content-Type': 'text/plain' },
  },
  {
    name: 'create: event types not a list',
    method: 'POST',
    path: () => '/client-subscriptions',
    body: { ...valid, eventTypes: 'WEE_Remand' },
    compare: 'message-prefix',
  },
  { name: 'get', path: SUB, headers: { 'X-Correlation-Id': CORRELATION_ID } },
  { name: "get: another client's subscription", path: (ids) => `/client-subscriptions/${ids.otherSubscriptionId}` },
  { name: 'get: unknown id', path: () => '/client-subscriptions/aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44' },
  { name: 'get: malformed id', path: () => '/client-subscriptions/abc' },
  {
    name: 'update',
    method: 'PUT',
    path: SUB,
    body: {
      notificationEndpoint: { callbackUrl: 'https://client.example.org/v2' },
      eventTypes: ['WEE_Detention', 'WEE_Remand'],
    },
  },
  { name: 'update: invalid', method: 'PUT', path: SUB, body: { eventTypes: ['WEE_Remand'] } },
  {
    name: 'update: unknown id',
    method: 'PUT',
    path: () => '/client-subscriptions/aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44',
    body: valid,
  },
  { name: 'get after update', path: SUB },
  {
    name: 'rotate: wrong key',
    method: 'POST',
    path: (ids) => `${SUB(ids)}/secret/rotate`,
    body: { keyId: 'kid-v1-other' },
  },
  { name: 'rotate: no key', method: 'POST', path: (ids) => `${SUB(ids)}/secret/rotate`, body: {} },
  {
    name: 'rotate',
    method: 'POST',
    path: (ids) => `${SUB(ids)}/secret/rotate`,
    body: (ids: Ids) => ({ keyId: ids.keyId }),
  },
  {
    name: 'document: download, Material declares the length',
    path: (ids) => `${SUB(ids)}/documents/${DOCUMENTS.declared.documentId}`,
    binary: true,
  },
  {
    name: 'document: download, Material sends it chunked',
    path: (ids) => `${SUB(ids)}/documents/${DOCUMENTS.chunked.documentId}`,
    binary: true,
  },
  { name: 'document: unknown', path: (ids) => `${SUB(ids)}/documents/6c198796-08bb-4803-b456-fa0c29ca6021` },
  {
    name: "document: another client's subscription",
    path: (ids) => `/client-subscriptions/${ids.otherSubscriptionId}/documents/6c198796-08bb-4803-b456-fa0c29ca6021`,
  },
  { name: 'document: malformed id', path: (ids) => `${SUB(ids)}/documents/abc` },
  {
    name: 'document: invalid correlation id (not audited)',
    path: (ids) => `${SUB(ids)}/documents/6c198796-08bb-4803-b456-fa0c29ca6021`,
    headers: { 'X-Correlation-Id': 'zzz' },
  },
  {
    name: 'hearing events (not implemented)',
    path: (ids) => `${SUB(ids)}/hearing-events/6c198796-08bb-4803-b456-fa0c29ca6021`,
  },
  {
    name: 'notification: unknown event type',
    method: 'POST',
    path: () => '/notifications',
    token: null,
    body: { ...event, eventType: 'NOT_A_TYPE' },
  },
  {
    name: 'notification: missing fields',
    method: 'POST',
    path: () => '/notifications',
    token: null,
    body: { eventType: 'WEE_Remand' },
    compare: 'message-parts',
  },
  {
    name: 'notification: bad uuid',
    method: 'POST',
    path: () => '/notifications',
    token: null,
    body: { ...event, eventId: 'abc' },
    compare: 'message-prefix',
  },
  {
    name: 'notification: bad timestamp',
    method: 'POST',
    path: () => '/notifications',
    token: null,
    body: { ...event, timestamp: '2024-01-15' },
    compare: 'message-prefix',
  },
  {
    name: 'notification: nested errors',
    method: 'POST',
    path: () => '/notifications',
    token: null,
    body: {
      ...event,
      defendant: { ...event.defendant, custodyEstablishmentDetails: { emailAddress: 'not an email' }, cases: [{}] },
    },
    compare: 'message-parts',
  },
  {
    name: 'notification: introspection payload',
    method: 'POST',
    path: () => '/notifications',
    token: null,
    body: { ...event, payload: { nodeType: 'OBJECT', containerNode: true, object: true } },
  },
  ...(INCLUDE_QUEUE
    ? [
        {
          name: 'notification: queued',
          method: 'POST',
          path: () => '/notifications',
          token: null,
          body: event,
        } satisfies Case,
      ]
    : []),
  {
    name: 'mock callback: no headers',
    method: 'POST',
    path: () => '/mock-callback',
    token: null,
    rawBody: '{}',
    headers: { 'Content-Type': 'application/json' },
  },
  {
    name: 'mock callback: bad signature',
    method: 'POST',
    path: () => '/mock-callback',
    token: null,
    rawBody: '{}',
    headers: { 'Content-Type': 'application/json', 'X-Key-Id': 'kid-v1-x', 'X-Signature': 'bad' },
  },
  { name: 'mock callback: received', path: () => '/mock-callback/received', token: null },
  { name: 'delete', method: 'DELETE', path: SUB },
  { name: 'get after delete', path: SUB },
  {
    name: 'delete again, JSON content type and no body',
    method: 'DELETE',
    path: SUB,
    headers: { 'Content-Type': 'application/json' },
  },
];

async function runCase(baseUrl: string, c: Case, ids: Ids): Promise<Result> {
  const headers: Record<string, string> = { ...c.headers };
  const auth = c.token === undefined ? A : c.token;
  if (auth) headers.Authorization = auth;
  let body: string | undefined;
  if (c.rawBody !== undefined) {
    body = c.rawBody;
    headers['Content-Type'] ??= 'application/json';
  } else if (c.body !== undefined) {
    body = JSON.stringify(typeof c.body === 'function' ? (c.body as (ids: Ids) => unknown)(ids) : c.body);
    headers['Content-Type'] ??= 'application/json';
  }
  const response = await fetch(baseUrl + c.path(ids), { method: c.method ?? 'GET', headers, body });
  const bytes = Buffer.from(await response.arrayBuffer());
  const text =
    c.binary && response.ok
      ? `sha256:${createHash('sha256').update(bytes).digest('hex')} bytes:${bytes.length}`
      : bytes.toString('utf8');
  if (c.capture && response.ok) c.capture(JSON.parse(text) as Record<string, unknown>, ids);
  const pick = (name: string) => response.headers.get(name) ?? '';
  return {
    status: response.status,
    contentType: (pick('content-type').split(';')[0] ?? '').trim(),
    headers: {
      'www-authenticate': pick('www-authenticate'),
      'x-correlation-id': c.headers?.['X-Correlation-Id']
        ? pick('x-correlation-id')
        : pick('x-correlation-id')
          ? '<generated>'
          : '',
      'content-disposition': pick('content-disposition'),
      ...(c.binary && { 'content-length': pick('content-length') }),
    },
    body: text,
  };
}

// Values that legitimately differ between two runs.
function normalise(text: string, ids: Ids): string {
  let out = text;
  if (ids.subscriptionId) out = out.replaceAll(ids.subscriptionId, '<subscription>');
  if (ids.otherSubscriptionId) out = out.replaceAll(ids.otherSubscriptionId, '<other-subscription>');
  if (ids.keyId) out = out.replaceAll(ids.keyId, '<key-id>');
  return out
    .replace(/kid-v1-[0-9a-f-]{36}/g, '<key-id>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<instant>')
    .replace(/"secret":"[A-Za-z0-9+/=]+"/g, '"secret":"<secret>"')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) =>
      KNOWN_UUIDS.has(m) ? m : '<uuid>',
    );
}
const KNOWN_UUIDS = new Set([
  CLIENT_A,
  CLIENT_B,
  CORRELATION_ID,
  event.eventId,
  event.materialId,
  event.hearingId,
  event.defendant.masterDefendantId,
  'aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44',
]);

function compareBodies(mode: Compare, java: string, ts: string): boolean {
  if (mode === 'exact') return java === ts;
  const parse = (text: string) =>
    JSON.parse(text) as { error?: string; message?: string; events?: { eventName: string }[] };
  const [j, t] = [parse(java), parse(ts)];
  if (mode === 'event-types-unordered') {
    const sort = (body: typeof j) =>
      JSON.stringify([...(body.events ?? [])].sort((a, b) => a.eventName.localeCompare(b.eventName)));
    return sort(j) === sort(t);
  }
  if (j.error !== t.error) return false;
  if (mode === 'message-parts')
    return (j.message ?? '').split('; ').sort().join('; ') === (t.message ?? '').split('; ').sort().join('; ');
  // Spring's text after the first colon names Java classes and methods; compare what precedes it.
  const prefix = (m = '') => m.split(':')[0];
  return prefix(j.message) === prefix(t.message);
}

async function resetDatabase(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('TRUNCATE client_hmac, client_events, client, document_mapping CASCADE');
  for (const { documentId, materialId } of Object.values(DOCUMENTS)) {
    await client.query(
      `INSERT INTO document_mapping (document_id, material_id, event_type_id, created_at)
       SELECT $1, $2, id, now() FROM event_type WHERE event_name = 'WEE_Remand'`,
      [documentId, materialId],
    );
  }
  await client.end();
}

// Collects audit messages published while `run` executes.
async function withAuditCapture<T>(run: () => Promise<T>): Promise<{ result: T; messages: string[] }> {
  const messages: string[] = [];
  const connection = rhea.create_container().connect({
    host: process.env.ARTEMIS_HOST ?? 'localhost',
    port: 61616,
    transport: 'tls',
    ca: readFileSync(new URL('../stack/certs/ca.pem', import.meta.url)),
    checkServerIdentity: () => undefined,
  });
  await new Promise<void>((resolve) => {
    connection.open_receiver({ source: { address: 'jms.topic.auditing.event', capabilities: ['topic'] } });
    connection.once('receiver_open', () => resolve());
  });
  connection.on('message', (context: EventContext) => {
    const { body } = context.message as { body: unknown };
    messages.push(Buffer.isBuffer(body) ? body.toString() : String((body as { content?: Buffer })?.content ?? body));
  });
  const result = await run();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  connection.close();
  return { result, messages };
}

async function runAll(baseUrl: string): Promise<{ results: Result[]; ids: Ids; audit: string[] }> {
  const ids: Ids = {};
  const { result, messages } = await withAuditCapture(async () => {
    const results: Result[] = [];
    for (const c of CASES) results.push(await runCase(baseUrl, c, ids));
    return results;
  });
  return { results: result, ids, audit: messages.map((m) => normalise(m, ids)) };
}

await Promise.all([resetDatabase(JAVA_DB), resetDatabase(TS_DB)]);
const java = await runAll(JAVA_URL);
const ts = await runAll(TS_URL);

let failures = 0;
CASES.forEach((c, i) => {
  const [j, t] = [java.results[i]!, ts.results[i]!];
  const jBody = normalise(j.body, java.ids);
  const tBody = normalise(t.body, ts.ids);
  const problems: string[] = [];
  if (j.status !== t.status) problems.push(`status ${j.status} vs ${t.status}`);
  if (j.contentType !== t.contentType) problems.push(`content-type "${j.contentType}" vs "${t.contentType}"`);
  for (const name of Object.keys(j.headers)) {
    if (j.headers[name] !== t.headers[name]) problems.push(`${name} "${j.headers[name]}" vs "${t.headers[name]}"`);
  }
  if (!compareBodies(c.compare ?? 'exact', jBody, tBody))
    problems.push(`body\n      java: ${jBody}\n      ts:   ${tBody}`);
  if (problems.length > 0) failures += 1;
  console.log(`${problems.length === 0 ? 'OK  ' : 'DIFF'} ${c.name}${problems.map((p) => `\n    ${p}`).join('')}`);
});

const auditSame = JSON.stringify(java.audit) === JSON.stringify(ts.audit);
console.log(`${auditSame ? 'OK  ' : 'DIFF'} audit messages (${java.audit.length} java, ${ts.audit.length} ts)`);
if (!auditSame) {
  failures += 1;
  for (let i = 0; i < Math.max(java.audit.length, ts.audit.length); i++) {
    if (java.audit[i] !== ts.audit[i])
      console.log(`    #${i}\n      java: ${java.audit[i]}\n      ts:   ${ts.audit[i]}`);
  }
}
console.log(`\n${CASES.length - failures + (auditSame ? 1 : 0)}/${CASES.length + 1} match`);
process.exit(failures === 0 ? 0 : 1);
