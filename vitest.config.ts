import { defineConfig } from 'vitest/config';

// Two projects. test/unit needs nothing outside the process. test/integration needs the stack's
// Postgres (TEST_DATABASE_URL, default localhost:5433), and its Artemis, certificate and Service Bus
// suites also skip unless TEST_ARTEMIS_HOST, stack/certs and TEST_SERVICE_BUS say they can run
// (TEST_REQUIRE turns a skip into a failure). `npm test` runs both; `npm run test:unit` runs only
// the first, with no stack.
export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['test/unit/**/*.test.ts'] } },
      { extends: true, test: { name: 'integration', include: ['test/integration/**/*.test.ts'] } },
    ],
    // Quiet logs for anything a test builds from the configuration (see test/helpers/setup.ts).
    setupFiles: ['test/helpers/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/generated/**'],
      reporter: ['text', 'json-summary', 'html'],
    },
  },
});
