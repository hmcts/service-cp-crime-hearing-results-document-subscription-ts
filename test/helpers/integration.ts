import { it } from 'vitest';

// The integration suites skip when what they need is missing. TEST_REQUIRE (comma-separated:
// certs, artemis, service-bus) names the ones a run must not skip: CI sets it, so that a missing
// certificate, broker or emulator fails the run instead of skipping its tests silently.
const SUITES = ['certs', 'artemis', 'service-bus'] as const;
type Suite = (typeof SUITES)[number];

const required = new Set(
  (process.env.TEST_REQUIRE ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean),
);
for (const name of required) {
  if (!(SUITES as readonly string[]).includes(name)) {
    throw new Error(`TEST_REQUIRE: unknown suite "${name}" (expected ${SUITES.join(', ')})`);
  }
}

const NEEDS: Record<Suite, string> = {
  certs: 'stack/certs/broker.pem (run stack/certs.sh)',
  artemis: 'TEST_ARTEMIS_HOST and a broker on it (stack/up.sh)',
  'service-bus': 'TEST_SERVICE_BUS and the Service Bus emulator (stack/up.sh)',
};

// Whether the suite can run. When it cannot but is required, a failing test says why.
export function canRun(suite: Suite, ready: boolean): boolean {
  if (!ready && required.has(suite)) {
    it(`runs the ${suite} tests, which TEST_REQUIRE requires`, () => {
      throw new Error(`TEST_REQUIRE includes ${suite}, which needs ${NEEDS[suite]}`);
    });
  }
  return ready;
}
