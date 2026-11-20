// Sends inputs on the edge of the two services' validation rules to the Java service and to another
// service (the idiomatic variant), and prints the status each answers. Used to list the inputs one
// accepts and the other refuses (IDIOMATIC.md). Both run as stack/run-java.sh and stack/run-ts.sh
// start them (AUTH_MODE=OFF).
//
//   JAVA_URL=http://localhost:4551 TS_URL=http://localhost:4552 npx tsx scripts/accept-probe.ts
const JAVA_URL = process.env.JAVA_URL ?? 'http://localhost:4551';
const TS_URL = process.env.TS_URL ?? 'http://localhost:4552';

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const AUTH = `Bearer ${part({ alg: 'RS256', typ: 'JWT' })}.${part({ azp: '44444444-4444-4444-4444-444444444444' })}.c2ln`;

const event = {
  eventId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  materialId: '6c198796-08bb-4803-b456-fa0c29ca6021',
  hearingId: '7f3b0726-ab6e-8579-2bb4-dd0870bcbf5a',
  // An unknown event type, so that nothing is queued; the body is still validated.
  eventType: 'PROBE_ONLY',
  timestamp: '2024-01-15T10:30:00Z',
  defendant: {
    masterDefendantId: '8b8f1c3a-9a41-4f0f-b8a0-1c23d9e8a111',
    name: 'John Doe',
    custodyEstablishmentDetails: { emailAddress: 'prison@example.com' },
    cases: [{ urn: 'CT98KRYCAP' }],
  },
};
const withDefendant = (patch: object) => ({ ...event, defendant: { ...event.defendant, ...patch } });

interface Probe {
  name: string;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
}

const PROBES: Probe[] = [
  { name: 'path id 1-1-1-1-1', path: '/client-subscriptions/1-1-1-1-1' },
  { name: 'path id in upper case', path: '/client-subscriptions/AA12F3DD-4CC1-4DA7-B9EA-552FA3B9BC44' },
  { name: 'X-Correlation-Id 1-1-1-1-1', path: '/event-types', headers: { 'X-Correlation-Id': '1-1-1-1-1' } },
  { name: 'X-Correlation-Id empty (event-types)', path: '/event-types', headers: { 'X-Correlation-Id': '' } },
  {
    name: 'X-Correlation-Id empty, known event type',
    path: '/notifications',
    method: 'POST',
    headers: { 'X-Correlation-Id': '' },
    body: {
      ...event,
      eventType: 'WEE_Remand',
      defendant: { ...event.defendant, custodyEstablishmentDetails: undefined },
    },
  },
  {
    name: 'timestamp epoch seconds (number)',
    path: '/notifications',
    method: 'POST',
    rawBody: JSON.stringify({ ...event, timestamp: 0 }).replace('"timestamp":0', '"timestamp":1730368800'),
  },
  {
    name: 'timestamp epoch seconds (string)',
    path: '/notifications',
    method: 'POST',
    body: { ...event, timestamp: '1730368800.5' },
  },
  {
    name: 'timestamp with nanoseconds',
    path: '/notifications',
    method: 'POST',
    body: { ...event, timestamp: '2024-01-15T10:30:00.123456789Z' },
  },
  {
    name: 'timestamp offset +0100',
    path: '/notifications',
    method: 'POST',
    body: { ...event, timestamp: '2024-01-15T10:30:00+0100' },
  },
  {
    name: 'timestamp offset +01',
    path: '/notifications',
    method: 'POST',
    body: { ...event, timestamp: '2024-01-15T10:30:00+01' },
  },
  {
    name: 'timestamp leap second',
    path: '/notifications',
    method: 'POST',
    body: { ...event, timestamp: '2016-12-31T23:59:60Z' },
  },
  {
    name: 'timestamp 24:00',
    path: '/notifications',
    method: 'POST',
    body: { ...event, timestamp: '2024-01-15T24:00:00Z' },
  },
  { name: 'timestamp empty string', path: '/notifications', method: 'POST', body: { ...event, timestamp: '' } },
  { name: 'eventType a number', path: '/notifications', method: 'POST', body: { ...event, eventType: 42 } },
  {
    name: 'eventId a urn:uuid',
    path: '/notifications',
    method: 'POST',
    body: { ...event, eventId: `urn:uuid:${event.eventId}` },
  },
  {
    name: 'eventId upper case',
    path: '/notifications',
    method: 'POST',
    body: { ...event, eventId: event.eventId.toUpperCase() },
  },
  {
    name: 'email without a dot in the domain',
    path: '/notifications',
    method: 'POST',
    body: withDefendant({ custodyEstablishmentDetails: { emailAddress: 'prison@localhost' } }),
  },
  {
    name: 'email with a quoted local part',
    path: '/notifications',
    method: 'POST',
    body: withDefendant({ custodyEstablishmentDetails: { emailAddress: '"a b"@example.com' } }),
  },
  {
    name: 'email with a non-ASCII domain',
    path: '/notifications',
    method: 'POST',
    body: withDefendant({ custodyEstablishmentDetails: { emailAddress: 'a@exämple.com' } }),
  },
  {
    name: 'email an IP literal',
    path: '/notifications',
    method: 'POST',
    body: withDefendant({ custodyEstablishmentDetails: { emailAddress: 'a@[127.0.0.1]' } }),
  },
  { name: 'dateOfBirth null', path: '/notifications', method: 'POST', body: withDefendant({ dateOfBirth: null }) },
  {
    name: 'custodyEstablishmentDetails null',
    path: '/notifications',
    method: 'POST',
    body: withDefendant({ custodyEstablishmentDetails: null }),
  },
  { name: 'cases null', path: '/notifications', method: 'POST', body: withDefendant({ cases: null }) },
  { name: 'payload an array', path: '/notifications', method: 'POST', body: { ...event, payload: [] } },
  { name: 'name a number', path: '/notifications', method: 'POST', body: withDefendant({ name: 7 }) },
  { name: 'unknown top-level field', path: '/notifications', method: 'POST', body: { ...event, extra: true } },
  {
    name: 'subscription: callbackUrl a number',
    path: '/client-subscriptions/aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44',
    method: 'PUT',
    body: { notificationEndpoint: { callbackUrl: 1 }, eventTypes: ['WEE_Remand'] },
  },
  {
    name: 'subscription: eventTypes holding a number',
    path: '/client-subscriptions/aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44',
    method: 'PUT',
    body: { notificationEndpoint: { callbackUrl: 'https://a.example' }, eventTypes: [1] },
  },
  {
    name: 'rotate: keyId a number',
    path: '/client-subscriptions/aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44/secret/rotate',
    method: 'POST',
    body: { keyId: 5 },
  },
  {
    name: 'body as text/plain JSON',
    path: '/notifications',
    method: 'POST',
    rawBody: JSON.stringify(event),
    headers: { 'Content-Type': 'text/plain' },
  },
  {
    name: 'PATCH a subscription',
    path: '/client-subscriptions/aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44',
    method: 'PATCH',
    body: {},
  },
];

async function status(base: string, probe: Probe): Promise<number> {
  const headers: Record<string, string> = { Authorization: AUTH, ...probe.headers };
  let body: string | undefined;
  if (probe.rawBody !== undefined || probe.body !== undefined) {
    body = probe.rawBody ?? JSON.stringify(probe.body);
    headers['Content-Type'] ??= 'application/json';
  }
  const response = await fetch(base + probe.path, { method: probe.method ?? 'GET', headers, body });
  await response.arrayBuffer();
  return response.status;
}

const accepted = (code: number) => code < 400 || code === 404 || code === 409;
let differ = 0;
for (const probe of PROBES) {
  const [java, ts] = [await status(JAVA_URL, probe), await status(TS_URL, probe)];
  const kind =
    java === ts
      ? 'same'
      : accepted(java) && !accepted(ts)
        ? 'Java accepts, TS refuses'
        : !accepted(java) && accepted(ts)
          ? 'TS accepts, Java refuses'
          : 'status differs';
  if (java !== ts) differ++;
  console.log(
    `${java === ts ? 'SAME' : 'DIFF'} ${String(java).padEnd(3)} ${String(ts).padEnd(3)} ${probe.name}${java === ts ? '' : `  (${kind})`}`,
  );
}
console.log(`\n${differ}/${PROBES.length} differ`);
