import { existsSync, readFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import rhea, { type EventContext } from 'rhea';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtemisAuditSender, checkBrokerConnectivity } from '../../src/platform/audit/audit.js';
import { canRun } from '../helpers/integration.js';
import { capturingLogger } from '../helpers/logging.js';

// A broker that closes the link or the connection with an error must not take the service down:
// the Java JMS sender logs and carries on. Uses the stack's certificates (stack/certs.sh).
const CERTS = new URL('../../stack/certs/', import.meta.url);
const HAVE_CERTS = existsSync(new URL('broker.pem', CERTS));

async function until(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe.skipIf(!canRun('certs', HAVE_CERTS))('ArtemisAuditSender against a broker that closes with errors', () => {
  const cleanup: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  });

  // Each attach is answered by the next action; once they run out the link is accepted.
  async function broker(actions: ('closeLink' | 'closeConnection')[]) {
    const server = rhea.create_container();
    const received: unknown[] = [];
    let attaches = 0;
    server.on('receiver_open', (context: EventContext) => {
      attaches++;
      const action = actions.shift();
      if (action === 'closeLink') {
        context.receiver!.close({
          condition: 'amqp:unauthorized-access',
          description: 'User does not have permission SEND',
        });
      } else if (action === 'closeConnection') {
        context.connection.close({ condition: 'amqp:unauthorized-access', description: 'denied' });
      }
    });
    server.on('message', (context: EventContext) => received.push(context.message?.body));
    const listener = server.listen({
      port: 0,
      transport: 'tls',
      key: readFileSync(new URL('broker.key', CERTS)),
      cert: readFileSync(new URL('broker.pem', CERTS)),
    });
    await new Promise((resolve) => listener.once('listening', resolve));
    cleanup.push(() => void listener.close());
    return { port: (listener.address() as AddressInfo).port, received, attaches: () => attaches };
  }

  function sender(port: number) {
    const { logger, lines } = capturingLogger();
    const audit = new ArtemisAuditSender({ hosts: ['localhost'] } as never, logger, {
      ca: readFileSync(new URL('ca.pem', CERTS)),
      port,
    });
    cleanup.push(() => audit.close());
    return { audit, lines };
  }

  it('reopens the link after the broker closes it with an error', { timeout: 20_000 }, async () => {
    const { port, received, attaches } = await broker(['closeLink']);
    const { audit, lines } = sender(port);

    await audit.send({ n: 1 });
    expect(received).toEqual(['{"n":1}']);
    expect(attaches()).toBe(2);
    expect(lines()).toContainEqual(
      expect.objectContaining({
        event: 'audit.broker.sender_closed',
        reason: 'amqp:unauthorized-access: User does not have permission SEND',
      }),
    );
  });

  it('reconnects after the broker closes the connection with an error', { timeout: 20_000 }, async () => {
    const { port, received, attaches } = await broker(['closeConnection']);
    const { audit, lines } = sender(port);

    // The first attach may race the close, so send once the second connection has attached.
    await until(() => attaches() === 2);
    await audit.send({ n: 2 });
    await until(() => received.length === 1);
    // rhea re-attaches the same link; a second one would be a leak per reconnect.
    expect(attaches()).toBe(2);
    expect(received).toEqual(['{"n":2}']);
    expect(lines()).toContainEqual(
      expect.objectContaining({ event: 'audit.broker.connection_error', reason: 'amqp:unauthorized-access: denied' }),
    );
  });
});

describe('ArtemisAuditSender with no broker', () => {
  // The Java library gives up after about one 2 s retry interval when the broker is down; waiting
  // the whole 15 s call timeout made every audited request 15 s slower during an outage.
  it('fails a send after about 3 s, not the 15 s call timeout', { timeout: 10_000 }, async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));

    const audit = new ArtemisAuditSender({ hosts: ['127.0.0.1'] } as never, capturingLogger().logger, { port });
    const started = Date.now();
    await expect(audit.send({ n: 1 })).rejects.toThrow('Audit broker not connected');
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(2_900);
    expect(elapsed).toBeLessThan(5_000);
    await audit.close();
  });
});

describe('checkBrokerConnectivity', () => {
  // A broker that accepts the TCP connection but never answers: the probe times out and must not
  // leave the half-open socket behind.
  it('closes the socket when it gives up on a connection that never opens', async () => {
    let serverSide: Socket | undefined;
    let closedByClient = false;
    const silent = createServer((socket) => {
      serverSide = socket;
      socket.resume();
      socket.on('close', () => (closedByClient = true));
    });
    await new Promise<void>((resolve) => silent.listen(0, resolve));
    const { port } = silent.address() as AddressInfo;
    try {
      expect(await checkBrokerConnectivity('127.0.0.1', { port }, 300)).toBe(false);
      await until(() => closedByClient, 2_000);
    } finally {
      serverSide?.destroy();
      await new Promise((resolve) => silent.close(resolve));
    }
  });
});
