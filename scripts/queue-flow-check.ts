// End-to-end check of the queue flow against ONE running service: POST /notifications, then the
// inbound queue, the Material lookups, the outbound queue and the signed callbacks, all observed
// through WireMock's request journal. Run it against the Java service and the TypeScript port in
// turn (they share the emulator's queues, so only one may run at a time), then compare:
//
//   SERVICE_URL=http://localhost:4551 SERVICE_DB=postgresql://postgres:postgres@localhost:5433/appdb_java \
//     OUT=java.json npx tsx scripts/queue-flow-check.ts
//   SERVICE_URL=http://localhost:4552 SERVICE_DB=postgresql://postgres:postgres@localhost:5433/appdb_ts \
//     OUT=ts.json npx tsx scripts/queue-flow-check.ts
//   npx tsx scripts/queue-flow-check.ts compare java.json ts.json
//
// Needs stack/up.sh (WireMock with the Material stubs on 8081, HTTPS on 8443) and the service
// running with AUTH_MODE=OFF. Subscription state in SERVICE_DB is cleared first.
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';

const WIREMOCK = process.env.WIREMOCK_URL ?? 'http://localhost:8081';
const CALLBACK_BASE = 'https://wiremock:8443/callback';
const EVENT_TYPE = 'PRISON_COURT_REGISTER_GENERATED';
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 60_000);
const RUNS = Number(process.env.RUNS ?? 5);

const CLIENTS = {
  first: '11111111-1111-1111-1111-111111111111',
  second: '22222222-2222-2222-2222-222222222222',
  otherEvent: '33333333-3333-3333-3333-333333333333',
};

const token = (azp: string) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `Bearer ${part({ alg: 'RS256', typ: 'JWT' })}.${part({ azp, roles: ['app.read', 'app.write'] })}.c2ln`;
};

const event = (materialId: string) => ({
  eventId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  materialId,
  hearingId: '7f3b0726-ab6e-8579-2bb4-dd0870bcbf5a',
  eventType: EVENT_TYPE,
  timestamp: '2024-01-15T10:30:00Z',
  defendant: {
    masterDefendantId: '8b8f1c3a-9a41-4f0f-b8a0-1c23d9e8a111',
    name: 'John Doe',
    dateOfBirth: '1990-05-15',
    custodyEstablishmentDetails: { emailAddress: 'prison@moj.gov.uk' },
    cases: [{ urn: 'CT98KRYCAP' }, { urn: 'AB75123123' }],
  },
});

interface JournalRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  loggedDate: number;
}

interface Callback {
  path: string;
  headers: Record<string, string>;
  signatureValid: boolean;
  body: unknown;
}

interface RunResult {
  notifyStatus: number;
  notifyBody: string;
  correlationIdEchoed: boolean;
  materialRequests: { method: string; path: string; headers: Record<string, string> }[];
  callbacks: Callback[];
  latencyMs: number;
  documentMappings: number;
  storedMappings: string[];
}

async function wiremock(path: string, init?: RequestInit) {
  const res = await fetch(WIREMOCK + path, init);
  if (!res.ok) throw new Error(`WireMock ${path}: ${res.status}`);
  return res.status === 204 ? undefined : ((await res.json()) as unknown);
}

async function journal(): Promise<JournalRequest[]> {
  const { requests } = (await wiremock('/__admin/requests')) as { requests: { request: JournalRequest }[] };
  return requests.map((r) => r.request).sort((a, b) => a.loggedDate - b.loggedDate);
}

const header = (headers: Record<string, string>, name: string) =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

const pick = (headers: Record<string, string>, names: string[]) =>
  Object.fromEntries(
    names.flatMap((name) => (header(headers, name) === undefined ? [] : [[name, header(headers, name)!]])),
  );

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

async function runOnce(service: string, db: pg.Pool, secrets: Map<string, Buffer>, run: number): Promise<RunResult> {
  await wiremock('/__admin/requests', { method: 'DELETE' });
  const materialId = `6c198796-08bb-4803-b456-fa0c29ca60${String(run).padStart(2, '0')}`;
  const correlationId = `c0ffee00-0000-4000-8000-0000000000${String(run).padStart(2, '0')}`;
  const before = await db.query<{ n: string }>('select count(*) as n from document_mapping');

  const started = Date.now();
  const notify = await fetch(`${service}/notifications`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlationId },
    body: JSON.stringify(event(materialId)),
  });
  const notifyBody = await notify.text();

  // Two subscribers to the event type, so two callbacks are expected; the third subscriber is for
  // another event type and must not be called.
  // Latency comes from WireMock's own timestamps, so the polling interval does not affect it.
  const deadline = started + TIMEOUT_MS;
  while ((await journal()).filter((r) => r.url.startsWith('/callback/')).length < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // Give a stray third callback (a bug) a moment to show up.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const requests = await journal();

  const callbackRequests = requests.filter((r) => r.url.startsWith('/callback/'));
  const callbacks = callbackRequests
    .map((r): Callback => {
      const keyId = header(r.headers, 'X-Key-Id') ?? '';
      const secret = secrets.get(keyId);
      const signature = header(r.headers, 'X-Signature') ?? '';
      const signatureValid =
        secret !== undefined && createHmac('sha256', secret).update(r.body, 'utf8').digest('base64') === signature;
      return {
        path: r.url,
        headers: {
          ...pick(r.headers, ['Content-Type', 'Accept']),
          'X-Key-Id': keyId.replace(UUID, '<uuid>'),
          'X-Correlation-Id':
            header(r.headers, 'X-Correlation-Id') === correlationId
              ? '<same as request>'
              : String(header(r.headers, 'X-Correlation-Id')),
        },
        signatureValid,
        body: JSON.parse(r.body.replace(UUID, (id) => (id === materialId ? '<materialId>' : id))) as unknown,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  const after = await db.query<{ n: string }>('select count(*) as n from document_mapping');
  // documentId is random per event: check each callback carries a stored one, record the row, mask it.
  const stored: string[] = [];
  for (const callback of callbacks) {
    const body = callback.body as { documentId?: string };
    const row = await db.query<{ material_id: string; event_type_id: number }>(
      'select material_id, event_type_id from document_mapping where document_id = $1',
      [body.documentId],
    );
    stored.push(
      row.rows.length === 1 ? `${row.rows[0]!.material_id} / event type ${row.rows[0]!.event_type_id}` : 'not stored',
    );
    body.documentId = row.rows.length === 1 ? '<stored documentId>' : `NOT STORED ${body.documentId}`;
  }

  return {
    notifyStatus: notify.status,
    notifyBody,
    correlationIdEchoed: notify.headers.get('x-correlation-id') === correlationId,
    materialRequests: requests
      .filter((r) => r.url.startsWith('/material-query-api/'))
      .map((r) => ({
        method: r.method,
        path: r.url.replace(materialId, '<materialId>'),
        headers: {
          ...pick(r.headers, ['Accept', 'CJSCPPUID']),
          'X-Correlation-Id':
            header(r.headers, 'X-Correlation-Id') === correlationId
              ? '<same as request>'
              : String(header(r.headers, 'X-Correlation-Id')),
        },
      })),
    callbacks,
    latencyMs: callbackRequests.length ? Math.max(...callbackRequests.map((r) => r.loggedDate)) - started : -1,
    documentMappings: Number(after.rows[0]!.n) - Number(before.rows[0]!.n),
    storedMappings: stored,
  };
}

async function check() {
  const service = process.env.SERVICE_URL ?? 'http://localhost:4552';
  const db = new pg.Pool({
    connectionString: process.env.SERVICE_DB ?? 'postgresql://postgres:postgres@localhost:5433/appdb_ts',
  });
  await db.query('delete from client_hmac; delete from client_events; delete from client');

  // A catch-all callback stub, so each subscriber gets its own path.
  await wiremock('/__admin/mappings', {
    method: 'POST',
    body: JSON.stringify({
      request: { method: 'POST', urlPathPattern: '/callback/.*' },
      response: { status: 200, headers: { 'Content-Type': 'application/json' }, jsonBody: { status: 'accepted' } },
    }),
  });

  const secrets = new Map<string, Buffer>();
  for (const [name, client] of Object.entries(CLIENTS)) {
    const res = await fetch(`${service}/client-subscriptions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: token(client) },
      body: JSON.stringify({
        notificationEndpoint: { callbackUrl: `${CALLBACK_BASE}/${name}` },
        eventTypes: [name === 'otherEvent' ? 'WEE_Layout5' : EVENT_TYPE],
      }),
    });
    if (res.status !== 201) throw new Error(`create subscription for ${name}: ${res.status} ${await res.text()}`);
    const { hmac } = (await res.json()) as { hmac: { keyId: string; secret: string } };
    secrets.set(hmac.keyId, Buffer.from(hmac.secret, 'base64'));
  }
  // The Java service's stub secret store (and the parity port's) keeps one secret for every key id:
  // the last one created. The idiomatic variant's keeps one per key id. SHARED_STUB_SECRET=false
  // checks each signature against its own key's secret.
  if (process.env.SHARED_STUB_SECRET !== 'false') {
    const last = [...secrets.values()].at(-1)!;
    for (const key of secrets.keys()) secrets.set(key, last);
  }

  const runs: RunResult[] = [];
  for (let run = 1; run <= RUNS; run++) {
    const result = await runOnce(service, db, secrets, run);
    console.log(
      `run ${run}: ${result.notifyStatus}, ${result.callbacks.length} callbacks, ` +
        `signatures ${result.callbacks.length && result.callbacks.every((c) => c.signatureValid) ? 'valid' : 'INVALID'}, ${result.latencyMs} ms`,
    );
    runs.push(result);
  }
  await db.end();
  writeFileSync(process.env.OUT ?? 'queue-flow.json', JSON.stringify(runs, null, 2));
}

function compare(javaFile: string, tsFile: string) {
  const strip = ({ latencyMs: _latency, ...rest }: RunResult) => rest;
  const java = JSON.parse(readFileSync(javaFile, 'utf8')) as RunResult[];
  const ts = JSON.parse(readFileSync(tsFile, 'utf8')) as RunResult[];
  let diffs = 0;
  java.forEach((run, i) => {
    const a = JSON.stringify(strip(run), null, 2);
    const b = JSON.stringify(strip(ts[i]!), null, 2);
    if (a === b) {
      console.log(`MATCH   run ${i + 1}`);
    } else {
      diffs++;
      console.log(`DIFF    run ${i + 1}\n--- java\n${a}\n--- ts\n${b}`);
    }
  });
  const median = (runs: RunResult[]) => {
    const values = runs.map((r) => r.latencyMs).sort((x, y) => x - y);
    return values[Math.floor(values.length / 2)];
  };
  console.log(`\n${java.length - diffs}/${java.length} runs match`);
  console.log(`latency POST -> last callback, median: java ${median(java)} ms, ts ${median(ts)} ms`);
  console.log(
    `java runs: ${java.map((r) => r.latencyMs).join(', ')} ms; ts runs: ${ts.map((r) => r.latencyMs).join(', ')} ms`,
  );
  process.exitCode = diffs ? 1 : 0;
}

if (process.argv[2] === 'compare') compare(process.argv[3]!, process.argv[4]!);
else await check();
