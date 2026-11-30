import { randomUUID } from 'node:crypto';
import type { Db } from '../db/database.js';
import { illegalArgument, notFound, property, statusError } from '../errors.js';
import type { components } from '../generated/api.js';
import type { HmacManager, KeyPair } from '../hmac.js';
import type { Logger } from '../logger.js';
import { instantString, timestampToInstant } from '../time.js';
import type { ClientSubscriptionRequest, RotateSecretRequest } from '../validation.js';
import { optional } from '../optional.js';

// SubscriptionService and SubscriptionValidationService. A subscription is one row in client (one per
// calling client), its event types in client_events and its HMAC key id in client_hmac.

export type ClientSubscription = components['schemas']['ClientSubscription'];
export type HmacCredentials = components['schemas']['HmacCredentials'];

interface ClientRow {
  client_id: string;
  subscription_id: string;
  callback_url: string;
  // Postgres timestamp text, e.g. "2026-10-31 18:21:30.792429".
  created_at: string;
  updated_at: string;
}

// The two instants a response carries, in ISO_INSTANT form.
interface Instants {
  createdAt: string;
  updatedAt: string;
}

// Called inside a write's transaction, just before it commits; a throw rolls the write back. The
// routes pass the audit hook's RESPONSE message here (see src/http/hooks/audit.ts).
export type BeforeCommit = () => Promise<void>;
const NOTHING_BEFORE_COMMIT: BeforeCommit = () => Promise.resolve();

const CLIENT_NOT_FOUND = 'Client not found for the provided clientId and subscriptionId';

export class SubscriptionService {
  constructor(
    private readonly db: Db,
    private readonly hmac: HmacManager,
    private readonly log: Logger,
  ) {}

  async createClientSubscription(
    clientId: string,
    request: ClientSubscriptionRequest,
    beforeCommit = NOTHING_BEFORE_COMMIT,
  ): Promise<ClientSubscription> {
    this.log.info(`createClientSubscription clientId:${clientId} eventTypeCount:${request.eventTypes.length}`);
    const existing = await this.findClientByClientId(clientId);
    if (existing) throw this.duplicate(clientId, existing);

    const eventTypeIds = await this.validateAndFetchEventTypeIds(request.eventTypes);
    const keyPair = this.hmac.newKey();
    const now = new Date();
    const client = {
      client_id: clientId,
      subscription_id: randomUUID(),
      callback_url: request.notificationEndpoint.callbackUrl,
      created_at: now,
      updated_at: now,
    };

    let secretStored = false;
    try {
      await this.db.transaction().execute(async (tx) => {
        await tx.insertInto('client').values(client).execute();
        await tx
          .insertInto('client_events')
          .values(eventTypeIds.map((id) => ({ subscription_id: client.subscription_id, event_type_id: id })))
          .execute();
        await tx
          .insertInto('client_hmac')
          .values({ subscription_id: client.subscription_id, key_id: keyPair.keyId })
          .execute();
        // Then the audit message, so that a failed one writes no secret.
        await beforeCommit();
        // The secret is written once the rows are in place and before they commit: a create that
        // loses a race for the client id fails at the insert above and never writes a secret, and
        // a failed write rolls the rows back. (Java writes the secret first; deliberate difference.)
        await this.hmac.storeKey(keyPair);
        secretStored = true;
      });
    } catch (err) {
      // The secret was written but the rows were not committed: remove it so that no secret is
      // left without a subscription. The original error still answers the request.
      if (secretStored) await this.deleteOrphanedKey(clientId, keyPair.keyId);
      // Two creates for one client can both pass the check above. The loser's insert waits for the
      // winner's commit and then violates client_pkey; it gets the same 409 as a sequential
      // duplicate. Java answers 500 with the database message here (deliberate difference).
      if (!isUniqueViolation(err, 'client_pkey')) throw err;
      const winner = await this.findClientByClientId(clientId);
      if (!winner) throw err;
      throw this.duplicate(clientId, winner);
    }

    this.log.info(`createClientSubscription complete clientId:${clientId} subscriptionId:${client.subscription_id}`);
    const instant = instantString(now);
    return toDto(client, { createdAt: instant, updatedAt: instant }, request.eventTypes, keyPair);
  }

  async updateClientSubscription(
    clientId: string,
    subscriptionId: string,
    request: ClientSubscriptionRequest,
    beforeCommit = NOTHING_BEFORE_COMMIT,
  ): Promise<ClientSubscription> {
    // The fetch first: SubscriptionValidationService answers 404 before this method logs.
    const client = await this.fetchClient(clientId, subscriptionId);
    this.log.info(`updateClientSubscription clientId:${clientId} subscriptionId:${subscriptionId}`);
    const eventTypeIds = await this.validateAndFetchEventTypeIds(request.eventTypes);
    const now = new Date();
    const updated = { ...client, callback_url: request.notificationEndpoint.callbackUrl };

    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('client')
        .set({ callback_url: updated.callback_url, updated_at: now })
        .where('client_id', '=', clientId)
        .execute();
      await tx.deleteFrom('client_events').where('subscription_id', '=', subscriptionId).execute();
      await tx
        .insertInto('client_events')
        .values(eventTypeIds.map((id) => ({ subscription_id: subscriptionId, event_type_id: id })))
        .execute();
      await beforeCommit();
    });
    return toDto(
      updated,
      { createdAt: timestampToInstant(client.created_at), updatedAt: instantString(now) },
      request.eventTypes,
    );
  }

  async getClientSubscription(clientId: string, subscriptionId: string): Promise<ClientSubscription> {
    const client = await this.fetchClient(clientId, subscriptionId);
    this.log.info(`getClientSubscription clientId:${clientId} subscriptionId:${subscriptionId}`);
    const rows = await this.db
      .selectFrom('client_events as ce')
      .innerJoin('event_type as et', 'et.id', 'ce.event_type_id')
      .select('et.event_name')
      .where('ce.subscription_id', '=', subscriptionId)
      .orderBy('et.event_name')
      .execute();
    return toDto(
      client,
      { createdAt: timestampToInstant(client.created_at), updatedAt: timestampToInstant(client.updated_at) },
      rows.map((row) => row.event_name),
    );
  }

  async deleteClientSubscription(
    clientId: string,
    subscriptionId: string,
    beforeCommit = NOTHING_BEFORE_COMMIT,
  ): Promise<void> {
    await this.fetchClient(clientId, subscriptionId);
    this.log.info(`deleteClientSubscription clientId:${clientId} subscriptionId:${subscriptionId}`);
    await this.db.transaction().execute(async (tx) => {
      await tx.deleteFrom('client_hmac').where('subscription_id', '=', subscriptionId).execute();
      await tx.deleteFrom('client_events').where('subscription_id', '=', subscriptionId).execute();
      await tx.deleteFrom('client').where('client_id', '=', clientId).execute();
      await beforeCommit();
    });
  }

  async rotateSubscriptionSecret(
    clientId: string,
    subscriptionId: string,
    request: RotateSecretRequest,
    beforeCommit = NOTHING_BEFORE_COMMIT,
  ): Promise<HmacCredentials> {
    await this.fetchClient(clientId, subscriptionId);
    this.log.info(`rotateSubscriptionSecret clientId:${clientId} subscriptionId:${subscriptionId}`);
    const existing = await this.db
      .selectFrom('client_hmac')
      .select('key_id')
      .where('subscription_id', '=', subscriptionId)
      .executeTakeFirst();
    if (!existing) throw notFound(`ClientHmac not found for the provided subscriptionId${subscriptionId}`);
    if (existing.key_id !== request.keyId) {
      throw notFound('Provided keyId does not match the current key for this subscription');
    }

    // The secret is replaced last, after the audit message, so that a failed message leaves the old
    // secret in place. (Java replaces the secret first and then updates the row.)
    const secret = await this.db.transaction().execute(async (tx) => {
      await tx.updateTable('client').set({ updated_at: new Date() }).where('client_id', '=', clientId).execute();
      await beforeCommit();
      return this.hmac.rotateSecret(request.keyId);
    });
    this.log.info(`rotateSubscriptionSecret complete subscriptionId:${subscriptionId} keyId:${request.keyId}`);
    return { keyId: request.keyId, secret };
  }

  // 403 unless the subscription belongs to the caller (document download).
  async assertClientOwnsSubscription(clientId: string, subscriptionId: string): Promise<void> {
    if (!(await this.findClient(clientId, subscriptionId))) {
      throw statusError(403, 'Access denied: subscription does not belong to this client');
    }
  }

  async hasAccess(subscriptionId: string, eventName: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('client_events as ce')
      .innerJoin('event_type as et', 'et.id', 'ce.event_type_id')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('ce.subscription_id', '=', subscriptionId)
      .where('et.event_name', '=', eventName)
      .executeTakeFirstOrThrow();
    return Number(row.count) > 0;
  }

  private async validateAndFetchEventTypeIds(eventTypes: string[]): Promise<number[]> {
    const requested = [...new Set(eventTypes)];
    const found = await this.db
      .selectFrom('event_type')
      .select(['id', 'event_name'])
      .where('event_name', 'in', requested)
      .execute();
    const foundNames = new Set(found.map((row) => row.event_name));
    const invalid = requested.filter((name) => !foundNames.has(name)).sort();
    if (invalid.length > 0) throw illegalArgument(`Invalid event type(s): ${invalid.join(', ')}`);
    return found.map((row) => row.id);
  }

  // Best effort: a failure here is logged and does not replace the error that caused it.
  private async deleteOrphanedKey(clientId: string, keyId: string): Promise<void> {
    try {
      await this.hmac.deleteKey(keyId);
      this.log.warn(`createClientSubscription not committed clientId:${clientId}; deleted its secret keyId:${keyId}`);
    } catch (err) {
      this.log.error(
        { err },
        `createClientSubscription not committed clientId:${clientId}; could not delete its secret keyId:${keyId}`,
      );
    }
  }

  private duplicate(clientId: string, existing: ClientRow): Error {
    this.log.warn(`duplicate subscription request clientId:${clientId} subscriptionId:${existing.subscription_id}`);
    return statusError(409, `subscription already exist with ${existing.subscription_id}`);
  }

  private async fetchClient(clientId: string, subscriptionId: string): Promise<ClientRow> {
    const client = await this.findClient(clientId, subscriptionId);
    if (!client) throw notFound(CLIENT_NOT_FOUND);
    return client;
  }

  private findClient(clientId: string, subscriptionId: string): Promise<ClientRow | undefined> {
    return this.db
      .selectFrom('client')
      .selectAll()
      .where('client_id', '=', clientId)
      .where('subscription_id', '=', subscriptionId)
      .executeTakeFirst();
  }

  private findClientByClientId(clientId: string): Promise<ClientRow | undefined> {
    return this.db.selectFrom('client').selectAll().where('client_id', '=', clientId).executeTakeFirst();
  }
}

// Postgres unique_violation (23505) on the named constraint.
function isUniqueViolation(err: unknown, constraint: string): boolean {
  return property(err, 'code') === '23505' && property(err, 'constraint') === constraint;
}

// ClientSubscriptionMapper: event types sorted, hmac only when a key pair is passed (create).
// Fields in alphabetical order, as Spring Boot 4's Jackson 3 writes them.
function toDto(
  client: Pick<ClientRow, 'subscription_id' | 'callback_url'>,
  instants: Instants,
  eventTypes: string[],
  keyPair?: KeyPair,
): ClientSubscription {
  return {
    clientSubscriptionId: client.subscription_id,
    createdAt: instants.createdAt,
    eventTypes: [...eventTypes].sort(),
    ...optional('hmac', keyPair && { keyId: keyPair.keyId, secret: keyPair.secret.toString('base64') }),
    notificationEndpoint: { callbackUrl: client.callback_url },
    updatedAt: instants.updatedAt,
  };
}
