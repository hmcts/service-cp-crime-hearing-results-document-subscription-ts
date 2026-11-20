import { readFileSync } from 'node:fs';
import rhea, { type EventContext } from 'rhea';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArtemisAuditSender, buildAuditMessage, checkBrokerConnectivity } from '../../src/platform/audit/audit.js';
import { canRun } from '../helpers/integration.js';
import { silentLogger } from '../helpers/logging.js';

// Runs against a real Artemis with TLS on 61616 (stack/up.sh) when TEST_ARTEMIS_HOST is set.
const HOST = process.env.TEST_ARTEMIS_HOST;
const tls = () => ({ ca: readFileSync(new URL('../../stack/certs/ca.pem', import.meta.url)) });

describe.skipIf(!canRun('artemis', Boolean(HOST)))('audit to Artemis', () => {
  const received: { CPPNAME: unknown; durable: unknown; body: string }[] = [];
  let listener: rhea.Connection;
  let sender: ArtemisAuditSender;

  beforeAll(async () => {
    listener = rhea
      .create_container()
      .connect({ host: HOST!, port: 61616, transport: 'tls', ...tls(), checkServerIdentity: () => undefined });
    await new Promise<void>((resolve) => {
      listener.open_receiver({ source: { address: 'jms.topic.auditing.event', capabilities: ['topic'] } });
      listener.once('receiver_open', () => resolve());
    });
    listener.on('message', (context: EventContext) => {
      const message = context.message as {
        body: unknown;
        durable?: boolean;
        application_properties?: Record<string, unknown>;
      };
      received.push({
        CPPNAME: message.application_properties?.CPPNAME,
        durable: message.durable,
        body: String(message.body),
      });
    });
    sender = new ArtemisAuditSender(
      { enabled: true, blockOnFailure: false, hosts: ['unreachable.invalid', HOST!] },
      silentLogger(),
      tls(),
    );
  });
  afterAll(async () => {
    await sender.close();
    listener.close();
  });

  it('publishes durably to the audit topic with the CPPNAME property, failing over past a dead broker', async () => {
    const message = buildAuditMessage(
      { eventName: 'hrds.get-event-types' },
      { correlationId: 'c0ffee00-0000-4000-8000-000000000000', userId: undefined, clientId: undefined, pathParams: {} },
      'f0f0f0f0-0000-4000-8000-000000000000',
      'REQUEST',
      null,
    );
    // The first host does not resolve; the send waits for the reconnect to the second.
    await sender.send(message);
    await expect.poll(() => received.length, { timeout: 5000 }).toBe(1);
    expect(received[0]).toEqual({
      CPPNAME: 'audit.events.audit-recorded',
      durable: true,
      body: JSON.stringify(message),
    });
  }, 20_000);

  it('probes broker connectivity', async () => {
    expect(await checkBrokerConnectivity(HOST!, tls())).toBe(true);
    expect(await checkBrokerConnectivity('127.0.0.1', { ...tls(), port: 1 })).toBe(false);
  });
});
