import { randomUUID } from 'node:crypto';
import { connect as tlsConnect, type ConnectionOptions as TlsOptions } from 'node:tls';
// rhea is CommonJS and exports a default container rather than named functions.
import rhea, { type Connection, type ConnectionOptions, type EventContext, type Sender } from 'rhea';
import type { AuditConfig } from '../../config.js';
import { property } from '../errors.js';
import { isUuid } from '../http/schemas.js';
import type { Logger } from '../logging.js';

// Port of the HMCTS cp-audit-springboot-annotations library (AuditFilter, AuditPayloadGenerationService,
// AuditSenderService): every audited request produces a REQUEST and a RESPONSE message on the
// Artemis topic jms.topic.auditing.event, with the same JSON envelope and CPPNAME property.
//
// The Java library speaks Artemis Core over JMS. There is no Core client for Node, so this uses
// AMQP 1.0 (rhea), which Artemis accepts on the same port (61616) by default. Consumers see the same
// address, body and properties either way.

export const AUDIT_EVENT_NAME = 'audit.events.audit-recorded';
const AUDIT_TOPIC = 'jms.topic.auditing.event';
export const ARTEMIS_PORT = 61616;
// Close to the library's connection URL: retry forever from 2 s, backing off to 30 s (rhea doubles
// the delay where the Core client multiplies it by 1.5).
const RETRY_INTERVAL_MS = 2_000;
const MAX_RETRY_INTERVAL_MS = 30_000;
// The library's call_timeout=15000: how long a send waits for the broker to accept a message.
const CALL_TIMEOUT_MS = 15_000;
// The library's connection_ttl=60000, as the AMQP idle timeout.
const CONNECTION_TTL_MS = 60_000;
// ArtemisConnectivityChecker's call_timeout=5000 and connection_ttl=5000 for the hourly probe.
const PROBE_TIMEOUT_MS = 5_000;
// Not from Java: how long the probe waits for the broker to close its socket before destroying it.
const PROBE_SOCKET_CLOSE_MS = 1_000;
// How long a send waits for a connection to the broker when there is none. The Java library makes
// one more connection attempt per send and gives up after about one retry interval (2 s, measured
// with the broker down), whether or not block-on-failure is set; waiting the whole call timeout here
// made every audited request 15 s slower during an outage. One retry interval plus a second, so that
// rhea's failover from a dead first broker to the second (after one retry interval) still succeeds.
const LINK_WAIT_MS = RETRY_INTERVAL_MS + 1_000;

// The @AuditDetail annotation.
export interface AuditDetail {
  eventName: string;
  action?: string;
  pathParams?: string[];
  origin?: string;
  component?: string;
}

export type AuditEventType = 'REQUEST' | 'RESPONSE';

export interface AuditRequestInfo {
  correlationId: string;
  // CJSCPPUID header, if any.
  userId: string | undefined;
  clientId: string | undefined;
  pathParams: Record<string, string>;
}

// The wire format, field order included, checked against messages the Java service sent (Jackson
// writes nulls here: the library's ObjectMapper has no NON_NULL inclusion).
export function buildAuditMessage(
  detail: AuditDetail,
  info: AuditRequestInfo,
  metadataId: string,
  eventType: AuditEventType,
  responseStatus: number | null,
  now = new Date(),
) {
  const timestamp = now.toISOString();
  // Only path ids that are UUIDs: the hook runs before Fastify validates the path.
  const pathParams: Record<string, string> = {};
  for (const name of detail.pathParams ?? []) {
    const value = uuidOrNull(info.pathParams[name]);
    if (value !== null) pathParams[name] = value;
  }
  // Jackson puts the @JsonProperty-renamed _metadata after the other fields.
  return {
    origin: detail.origin ?? 'hearing-results-document',
    component: detail.component ?? 'QUERY_API',
    timestamp,
    content: {
      eventName: detail.eventName,
      eventType,
      action: detail.action ?? 'View',
      clientId: uuidOrNull(info.clientId),
      materialId: null,
      caseId: null,
      hearingId: null,
      courtDocumentId: null,
      correlationId: info.correlationId,
      responseStatus,
      pathParams,
    },
    _metadata: { id: metadataId, name: AUDIT_EVENT_NAME, createdAt: timestamp, context: { user: info.userId ?? null } },
  };
}

export interface AuditSender {
  send(message: object): Promise<void>;
  close(): Promise<void>;
}

// Holds one AMQP connection with failover between the configured brokers and sends each message
// durably, waiting for the broker to accept it (the JmsTemplate send is synchronous too).
export class ArtemisAuditSender implements AuditSender {
  private readonly connection: Connection;
  // rhea re-attaches its links on reconnect, so the link is kept and only reopened once the broker
  // has closed it. While disconnected it may still report credit, hence the separate flag.
  private sender?: Sender;
  private connected = false;
  private readonly pending = new Map<string, { resolve: () => void; reject: (err: Error) => void }>();
  private readonly waiting = new Map<string, string>();

  constructor(config: AuditConfig, log: Logger, tls: TlsOptions = {}) {
    let attempt = 0;
    const options: ConnectionOptions = {
      ...tlsOptions(config.hosts[0]!, tls),
      // Alternates between the brokers on each reconnect. rhea expects { connect, host, port, options }.
      connection_details: () => {
        const host = config.hosts[attempt++ % config.hosts.length]!;
        return {
          host,
          port: tls.port ?? ARTEMIS_PORT,
          options: tlsOptions(host, tls),
          connect: (port: number, hostname: string, socketOptions: TlsOptions, callback: () => void) =>
            tlsConnect(port, hostname, socketOptions, callback),
        };
      },
      reconnect: true,
      initial_reconnect_delay: RETRY_INTERVAL_MS,
      max_reconnect_delay: MAX_RETRY_INTERVAL_MS,
      idle_time_out: CONNECTION_TTL_MS,
      // Keep reconnecting whatever the broker closed the connection with, as the JMS failover
      // transport does. rhea otherwise gives up and throws on anything but amqp:connection:forced.
      all_errors_non_fatal: true,
    };
    this.connection = rhea.create_container().connect(options);

    this.connection.on('connection_open', () => {
      log.info({ event: 'audit.broker.connected', hosts: config.hosts });
      this.connected = true;
      if (!this.sender) this.openSender();
    });
    this.connection.on('disconnected', (context: EventContext) => {
      this.connected = false;
      log.warn({ event: 'audit.broker.disconnected', reason: String(context.error ?? 'connection lost') });
      this.failPending(new Error(`Audit broker disconnected: ${String(context.error ?? 'connection lost')}`));
    });
    this.connection.on('connection_error', (context: EventContext) => {
      log.warn({ event: 'audit.broker.connection_error', reason: amqpError(context.connection.error) });
    });
    // The broker closed the link (for example no SEND permission): fail what it was sending and
    // reopen it after the retry interval. Unhandled, rhea throws on the container.
    this.connection.on('sender_error', (context: EventContext) => {
      log.warn({ event: 'audit.broker.sender_closed', reason: amqpError(context.sender?.error) });
      this.sender = undefined;
      this.failPending(new Error('Audit sender closed by broker'));
      setTimeout(() => {
        if (this.connected && !this.sender) this.openSender();
      }, RETRY_INTERVAL_MS).unref();
    });
    this.connection.on('sendable', () => this.flushWaiting());
    this.connection.on('accepted', (context: EventContext) => this.settle(context, undefined));
    this.connection.on('rejected', (context: EventContext) =>
      this.settle(context, new Error('Audit message rejected')),
    );
    this.connection.on('released', (context: EventContext) =>
      this.settle(context, new Error('Audit message released')),
    );
  }

  private openSender(): void {
    this.sender = this.connection.open_sender({ target: { address: AUDIT_TOPIC, capabilities: ['topic'] } });
  }

  // Sends durably and resolves once the broker accepts the message, bounded by the call timeout as
  // a blocking JMS send is. While the link is not ready (starting up, reconnecting) the message waits
  // for it, but if there is still no connection after LINK_WAIT_MS the send fails.
  send(message: object): Promise<void> {
    const tag = randomUUID();
    const body = JSON.stringify(message);
    return new Promise<void>((resolve, reject) => {
      const fail = (err: Error) => {
        this.pending.delete(tag);
        this.waiting.delete(tag);
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error('Audit send timed out')), CALL_TIMEOUT_MS);
      const linkTimer = setTimeout(() => {
        if (this.waiting.has(tag) && !this.connected) {
          clearTimeout(timer);
          fail(new Error('Audit broker not connected'));
        }
      }, LINK_WAIT_MS);
      const settled = () => (clearTimeout(timer), clearTimeout(linkTimer));
      this.pending.set(tag, {
        resolve: () => (settled(), resolve()),
        reject: (err) => (settled(), reject(err)),
      });
      this.waiting.set(tag, body);
      this.flushWaiting();
    });
  }

  private flushWaiting(): void {
    for (const [tag, body] of this.waiting) {
      if (!this.connected || !this.sender?.sendable()) return;
      this.waiting.delete(tag);
      // The JMS template sets CPPNAME, the selector consumers subscribe on, from the envelope name.
      this.sender.send({ body, durable: true, application_properties: { CPPNAME: AUDIT_EVENT_NAME } }, tag);
    }
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.connection.is_open()) return resolve();
      this.connection.once('connection_close', () => resolve());
      this.connection.close();
    });
  }

  private settle(context: EventContext, err: Error | undefined): void {
    const tag = context.delivery?.tag ? String(context.delivery.tag) : undefined;
    const entry = tag ? this.pending.get(tag) : undefined;
    if (!entry || !tag) return;
    this.pending.delete(tag);
    if (err) entry.reject(err);
    else entry.resolve();
  }

  // Messages already handed to the broker when the connection drops are failed; ones still
  // waiting for the link stay queued for the reconnect.
  private failPending(err: Error): void {
    for (const [tag, entry] of this.pending) {
      if (this.waiting.has(tag)) continue;
      entry.reject(err);
      this.pending.delete(tag);
    }
  }
}

// rhea's link and connection errors are AMQP error conditions, not Error objects.
function amqpError(error: unknown): string {
  const condition = property(error, 'condition');
  const description = property(error, 'description');
  // rhea sets both as strings.
  if (typeof condition !== 'string' || condition === '') return 'unknown';
  return `${condition}: ${typeof description === 'string' ? description : ''}`;
}

function uuidOrNull(value: string | undefined): string | null {
  return value !== undefined && isUuid(value) ? value.toLowerCase() : null;
}

// ArtemisConnectivityChecker: an hourly probe of each broker, logged.
export function checkBrokerConnectivity(
  host: string,
  tls: TlsOptions = {},
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    const connection = rhea.create_container().connect({ ...tlsOptions(host, tls), reconnect: false });
    const timer = setTimeout(() => finish(false), timeoutMs);
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      connection.removeAllListeners();
      connection.on('error', () => undefined);
      // Whatever state the probe stopped in, the socket goes: an open connection is closed politely
      // and then ended, a half-open one (TLS or AMQP handshake still running) is destroyed.
      const socket = connection.get_tls_socket();
      if (connection.is_open()) {
        connection.close();
        // After rhea has written the close frame (it does so on the next tick).
        setImmediate(() => socket?.end());
        setTimeout(() => socket?.destroy(), PROBE_SOCKET_CLOSE_MS).unref();
      } else {
        socket?.destroy();
      }
      resolve(ok);
    };
    connection.once('connection_open', () => finish(true));
    connection.once('disconnected', () => finish(false));
    connection.once('connection_error', () => finish(false));
  });
}

// The library connects with sslEnabled=true&verifyHost=false: TLS with the certificate chain checked
// (against the default trust store, or NODE_EXTRA_CA_CERTS here) but not the host name.
//
// SECURITY: checkServerIdentity is overridden so that the host name in the broker's certificate is
// not checked, exactly as the Java audit library does. Any certificate the trust store accepts is
// accepted for either broker host, so a party holding any certificate from that CA could stand in for
// the broker and read the audit stream. This is kept for parity (the brokers' certificates may not
// name the hosts the services connect to); turning host verification on should be done in both
// services together, after checking the brokers' certificates. See the README, known issues.
function tlsOptions(host: string, tls: TlsOptions) {
  return { host, port: ARTEMIS_PORT, transport: 'tls' as const, checkServerIdentity: () => undefined, ...tls };
}
