// Posts EVENTS notifications (10 at a time) to a service with one subscriber, then waits until
// WireMock has received a callback for each. Prints one CSV line: events,drain_ms,events_per_sec,callbacks.
// Used by scripts/benchmark.sh; expects an empty WireMock journal and a single subscriber.
const SERVICE = process.env.SERVICE_URL ?? 'http://localhost:4560';
const WIREMOCK = process.env.WIREMOCK_URL ?? 'http://localhost:8081';
const EVENTS = Number(process.env.EVENTS ?? 200);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 300_000);

const body = JSON.stringify({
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
});

async function callbacks(): Promise<{ count: number; last: number }> {
  const res = await fetch(`${WIREMOCK}/__admin/requests/find`, {
    method: 'POST',
    body: JSON.stringify({ method: 'POST', url: '/callback/bench' }),
  });
  const { requests } = (await res.json()) as { requests: { loggedDate: number }[] };
  return { count: requests.length, last: Math.max(0, ...requests.map((r) => r.loggedDate)) };
}

const started = Date.now();
let next = 0;
let rejected = 0;
await Promise.all(
  Array.from({ length: 10 }, async () => {
    while (next < EVENTS) {
      next++;
      const res = await fetch(`${SERVICE}/notifications`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      if (res.status !== 202) rejected++;
      await res.arrayBuffer();
    }
  }),
);

let seen = await callbacks();
while (seen.count < EVENTS - rejected && Date.now() - started < TIMEOUT_MS) {
  await new Promise((resolve) => setTimeout(resolve, 250));
  seen = await callbacks();
}
const drainMs = seen.count ? seen.last - started : -1;
const perSecond = drainMs > 0 ? ((seen.count / drainMs) * 1000).toFixed(1) : '0';
console.log([EVENTS, drainMs, perSecond, seen.count].join(','));
