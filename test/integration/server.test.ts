import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap } from '../../src/bootstrap.js';
import { loadConfig } from '../../src/config.js';
import { runService } from '../../src/signals.js';
import { createBareDatabase, type TestDatabase } from '../helpers/db.js';
import { capturingLogger } from '../helpers/logging.js';
import { FakeProcess } from '../helpers/process.js';

// The real bootstrap() against an empty database: it migrates, skips Service Bus (processors off),
// listens, serves, and shuts down cleanly on SIGTERM.

let database: TestDatabase;

beforeAll(async () => {
  database = await createBareDatabase();
});

afterAll(async () => {
  await database.drop();
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

describe('bootstrap', () => {
  it('migrates, starts, serves and exits 0 on SIGTERM', async () => {
    const port = await freePort();
    const url = new URL(database.url);
    const config = loadConfig({
      ENVIRONMENT_NAME: 'DEVELOPER',
      AUTH_MODE: 'OFF',
      AUDIT_ENABLED: 'false',
      AZURE_SERVICE_BUS_AUTO_START_PROCESSORS: 'false',
      DATASOURCE_URL: `jdbc:postgresql://${url.host}${url.pathname}`,
      DATASOURCE_USERNAME: decodeURIComponent(url.username),
      DATASOURCE_PASSWORD: decodeURIComponent(url.password),
      HOST: '127.0.0.1',
      SERVER_PORT: String(port),
    });
    const { logger, lines } = capturingLogger();
    const proc = new FakeProcess();

    await runService(bootstrap(config, logger), { log: logger, flush: () => undefined, process: proc });

    const response = await fetch(`http://127.0.0.1:${port}/event-types`, {
      headers: { authorization: `Bearer ${unsignedToken()}` },
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { events: unknown[] }).events).toHaveLength(41);

    proc.emit('SIGTERM');
    expect(await proc.exited).toBe(0);

    const messages = lines().map((line) => String(line.message));
    const at = (text: string) => messages.findIndex((message) => message.includes(text));
    expect(at('Successfully applied 16 migrations')).toBeGreaterThan(-1);
    expect(at('Successfully applied 16 migrations')).toBeLessThan(at('skipping queue initialisation'));
    expect(at('skipping queue initialisation')).toBeLessThan(at(`listening on 127.0.0.1:${port}`));
    expect(at('Received SIGTERM, shutting down')).toBeGreaterThan(at(`listening on 127.0.0.1:${port}`));
    expect(lines().filter((line) => line.level === 'ERROR' || line.level === 'FATAL')).toEqual([]);
    // Review item 25: neither the default Service Bus connection strings nor the database URL and
    // credentials appear in any line.
    const text = JSON.stringify(lines());
    for (const secret of ['SAS_KEY_VALUE', 'Endpoint=sb://', 'postgresql://', url.host]) {
      expect(text).not.toContain(secret);
    }
  });
});

// AUTH_MODE=OFF reads the client id from an unverified token.
function unsignedToken(): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ azp: '11111111-1111-1111-1111-111111111111' })}.`;
}
