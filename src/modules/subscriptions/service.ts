import { randomUUID } from 'node:crypto';
import type { Db } from '../../platform/db/database.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, property } from '../../platform/errors.js';
import type { Logger } from '../../platform/logging.js';
import type { HmacManager } from '../../platform/secrets/hmac.js';
import type { ClientSubscription, ClientSubscriptionRequest, HmacCredentials } from './schemas.js';

// A subscription is one row in client (one per calling client), its event types in client_events
// and its HMAC key id in client_hmac.

interface ClientRow {
  client_id: string;
  subscription_id: string;
  callback_url: string;
  created_at: Date;
  updated_at: Date;
}

// Called inside a write's transaction, just before it commits; a throw rolls the write back. The
// routes pass the audit hook's RESPONSE message here (see src/platform/audit/hook.ts).
export type BeforeCommit = () => Promise<void>;
const NOTHING_BEFORE_COMMIT: BeforeCommit = () => Promise.resolve();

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
    const existing = await this.findClientByClientId(clientId);
    if (existing) throw this.duplicate(clientId, existing);

    const eventTypeIds = await this.eventTypeIds(request.eventTypes);
    const keyPair = this.hmac.newKey();
    const now = new Date();
    const client: ClientRow = {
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
        // loses a race for the client id fails at the insert above and never writes a secret, and a
        // failed write rolls the rows back.
        await this.hmac.storeKey(keyPair);
        secretStored = true;
      });
    } catch (err) {
      // The secret was written but the rows were not committed: remove it so that no secret is left
      // without a subscription. The original error still answers the request.
      if (secretStored) await this.deleteOrphanedKey(clientId, keyPair.keyId);
      // Two creates for one client can both pass the check above. The loser's insert waits for the
      // winner's commit and then violates client_pkey; it gets the same 409 as a sequential duplicate.
      if (!isUniqueViolation(err, 'client_pkey')) throw err;
      const winner = await this.findClientByClientId(clientId);
      if (!winner) throw err;
      throw this.duplicate(clientId, winner);
    }

    this.log.info({
      event: 'client_subscription.created',
      subscriptionId: client.subscription_id,
      eventTypeCount: request.eventTypes.length,
    });
    return toDto(client, request.eventTypes, { keyId: keyPair.keyId, secret: keyPair.secret.toString('base64') });
  }

  async updateClientSubscription(
    clientId: string,
    subscriptionId: string,
    request: ClientSubscriptionRequest,
    beforeCommit = NOTHING_BEFORE_COMMIT,
  ): Promise<ClientSubscription> {
    const client = await this.fetchClient(clientId, subscriptionId);
    const eventTypeIds = await this.eventTypeIds(request.eventTypes);
    const updated: ClientRow = {
      ...client,
      callback_url: request.notificationEndpoint.callbackUrl,
      updated_at: new Date(),
    };

    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('client')
        .set({ callback_url: updated.callback_url, updated_at: updated.updated_at })
        .where('client_id', '=', clientId)
        .execute();
      await tx.deleteFrom('client_events').where('subscription_id', '=', subscriptionId).execute();
      await tx
        .insertInto('client_events')
        .values(eventTypeIds.map((id) => ({ subscription_id: subscriptionId, event_type_id: id })))
        .execute();
      await beforeCommit();
    });
    this.log.info({ event: 'client_subscription.updated', subscriptionId, eventTypeCount: request.eventTypes.length });
    return toDto(updated, request.eventTypes);
  }

  async getClientSubscription(clientId: string, subscriptionId: string): Promise<ClientSubscription> {
    const client = await this.fetchClient(clientId, subscriptionId);
    const rows = await this.db
      .selectFrom('client_events as ce')
      .innerJoin('event_type as et', 'et.id', 'ce.event_type_id')
      .select('et.event_name')
      .where('ce.subscription_id', '=', subscriptionId)
      .execute();
    return toDto(
      client,
      rows.map((row) => row.event_name),
    );
  }

  async deleteClientSubscription(
    clientId: string,
    subscriptionId: string,
    beforeCommit = NOTHING_BEFORE_COMMIT,
  ): Promise<void> {
    await this.fetchClient(clientId, subscriptionId);
    await this.db.transaction().execute(async (tx) => {
      await tx.deleteFrom('client_hmac').where('subscription_id', '=', subscriptionId).execute();
      await tx.deleteFrom('client_events').where('subscription_id', '=', subscriptionId).execute();
      await tx.deleteFrom('client').where('client_id', '=', clientId).execute();
      await beforeCommit();
    });
    this.log.info({ event: 'client_subscription.deleted', subscriptionId });
  }

  async rotateSubscriptionSecret(
    clientId: string,
    subscriptionId: string,
    keyId: string,
    beforeCommit = NOTHING_BEFORE_COMMIT,
  ): Promise<HmacCredentials> {
    await this.fetchClient(clientId, subscriptionId);
    const existing = await this.db
      .selectFrom('client_hmac')
      .select('key_id')
      .where('subscription_id', '=', subscriptionId)
      .executeTakeFirst();
    if (existing?.key_id !== keyId) throw new NotFoundError('keyId does not match the key of this subscription');

    // The secret is replaced last, after the audit message, so that a failed message leaves the old
    // secret in place. (Java replaces the secret first and then updates the row.)
    const secret = await this.db.transaction().execute(async (tx) => {
      await tx.updateTable('client').set({ updated_at: new Date() }).where('client_id', '=', clientId).execute();
      await beforeCommit();
      return this.hmac.rotateSecret(keyId);
    });
    this.log.info({ event: 'client_subscription.secret_rotated', subscriptionId, keyId });
    return { keyId, secret };
  }

  // 403 unless the subscription belongs to the caller (document download).
  async assertClientOwnsSubscription(clientId: string, subscriptionId: string): Promise<void> {
    if (!(await this.findClient(clientId, subscriptionId))) {
      throw new ForbiddenError('Subscription does not belong to this client');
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

  private async eventTypeIds(eventTypes: string[]): Promise<number[]> {
    const requested = [...new Set(eventTypes)];
    const found = await this.db
      .selectFrom('event_type')
      .select(['id', 'event_name'])
      .where('event_name', 'in', requested)
      .execute();
    const foundNames = new Set(found.map((row) => row.event_name));
    const unknown = requested.filter((name) => !foundNames.has(name)).sort();
    if (unknown.length > 0) throw new BadRequestError(`Unknown event types: ${unknown.join(', ')}`);
    return found.map((row) => row.id);
  }

  // Best effort: a failure here is logged and does not replace the error that caused it.
  private async deleteOrphanedKey(clientId: string, keyId: string): Promise<void> {
    try {
      await this.hmac.deleteKey(keyId);
      this.log.warn({ event: 'client_subscription.orphaned_secret_deleted', clientId, keyId });
    } catch (err) {
      this.log.error({ event: 'client_subscription.orphaned_secret_delete_failed', clientId, keyId, err });
    }
  }

  private duplicate(clientId: string, existing: ClientRow): Error {
    this.log.warn({ event: 'client_subscription.duplicate', clientId, subscriptionId: existing.subscription_id });
    return new ConflictError(`A subscription already exists for this client: ${existing.subscription_id}`);
  }

  private async fetchClient(clientId: string, subscriptionId: string): Promise<ClientRow> {
    const client = await this.findClient(clientId, subscriptionId);
    if (!client) throw new NotFoundError('Subscription not found');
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

// Field order and the omission of an absent hmac are the response schema's job (fast-json-stringify).
function toDto(client: ClientRow, eventTypes: string[], hmac?: HmacCredentials): ClientSubscription {
  return {
    clientSubscriptionId: client.subscription_id,
    notificationEndpoint: { callbackUrl: client.callback_url },
    eventTypes: [...eventTypes].sort(),
    createdAt: client.created_at.toISOString(),
    updatedAt: client.updated_at.toISOString(),
    hmac,
  };
}
