import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import rhea, { type EventContext } from 'rhea';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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

// The broker's certificate must name the host the service connects to. Java's audit library connects
// with verifyHost=false and would accept all three of these; the port refuses the two that do not match.
describe.skipIf(!canRun('certs', HAVE_CERTS))('ArtemisAuditSender verifies the broker host name', () => {
  const cleanup: (() => Promise<void> | void)[] = [];
  let dir: string;
  let otherHost: { key: Buffer; cert: Buffer };
  const ca = () => readFileSync(new URL('ca.pem', CERTS));
  const stackBroker = () => ({
    key: readFileSync(new URL('broker.key', CERTS)),
    cert: readFileSync(new URL('broker.pem', CERTS)),
  });

  // A certificate from the same trusted CA as the stack's broker certificate, but for another host.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'hrds-cert-'));
    const file = (name: string) => join(dir, name);
    const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' });
    openssl(
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=other-host',
      '-keyout',
      file('k'),
      '-out',
      file('csr'),
    );
    writeFileSync(file('san'), 'subjectAltName=DNS:other-host\n');
    openssl(
      'x509',
      '-req',
      '-in',
      file('csr'),
      '-CA',
      new URL('ca.pem', CERTS).pathname,
      '-CAkey',
      new URL('ca.key', CERTS).pathname,
      '-CAcreateserial',
      '-CAserial',
      file('srl'),
      '-days',
      '1',
      '-extfile',
      file('san'),
      '-out',
      file('crt'),
    );
    otherHost = { key: readFileSync(file('k')), cert: readFileSync(file('crt')) };
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  });

  async function broker(certificate: { key: Buffer; cert: Buffer }) {
    const server = rhea.create_container();
    const received: unknown[] = [];
    server.on('message', (context: EventContext) => received.push(context.message?.body));
    const listener = server.listen({ port: 0, transport: 'tls', ...certificate });
    await new Promise((resolve) => listener.once('listening', resolve));
    cleanup.push(() => void listener.close());
    return { port: (listener.address() as AddressInfo).port, received };
  }

  function sender(host: string, port: number) {
    const { logger, lines } = capturingLogger();
    const audit = new ArtemisAuditSender({ hosts: [host] } as never, logger, { ca: ca(), port });
    cleanup.push(() => audit.close());
    return { audit, messages: () => lines().map((line) => String(line.reason)) };
  }

  it('connects and sends when the certificate names the host', { timeout: 10_000 }, async () => {
    const { port, received } = await broker(stackBroker());
    expect(await checkBrokerConnectivity('localhost', { ca: ca(), port })).toBe(true);
    const { audit } = sender('localhost', port);
    await audit.send({ n: 1 });
    expect(received).toEqual(['{"n":1}']);
  });

  it('refuses a trusted certificate issued for another host', { timeout: 10_000 }, async () => {
    const { port, received } = await broker(otherHost);
    expect(await checkBrokerConnectivity('localhost', { ca: ca(), port })).toBe(false);
    const { audit, messages } = sender('localhost', port);
    await expect(audit.send({ n: 1 })).rejects.toThrow('Audit broker not connected');
    expect(received).toEqual([]);
    expect(messages().some((m) => m.includes("Host: localhost. is not in the cert's altnames"))).toBe(true);
  });

  it('refuses the certificate when connecting by an address it does not name', { timeout: 10_000 }, async () => {
    const { port } = await broker(stackBroker());
    expect(await checkBrokerConnectivity('127.0.0.1', { ca: ca(), port })).toBe(false);
    const { audit, messages } = sender('127.0.0.1', port);
    await expect(audit.send({ n: 1 })).rejects.toThrow('Audit broker not connected');
    expect(messages().some((m) => m.includes("IP: 127.0.0.1 is not in the cert's list"))).toBe(true);
  });
});
