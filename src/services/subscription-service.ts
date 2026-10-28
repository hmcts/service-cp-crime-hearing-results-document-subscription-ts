import { randomUUID } from 'node:crypto';
import type { Db } from '../db/database.js';
import { illegalArgument, notFound, statusError } from '../errors.js';
import type { components } from '../generated/api.js';
import type { HmacManager, KeyPair } from '../hmac.js';
import type { Logger } from '../logger.js';
import { instantString } from '../time.js';
import type { ClientSubscriptionRequest, RotateSecretRequest } from '../validation.js';

// SubscriptionService and SubscriptionValidationService. A subscription is one row in client (one per
// calling client), its event types in client_events and its HMAC key id in client_hmac.

export type ClientSubscription = components['schemas']['ClientSubscription'];
export type HmacCredentials = components['schemas']['HmacCredentials'];

interface ClientRow {
  client_id: string;
  subscription_id: string;
  callback_url: string;
  created_at: Date;
  updated_at: Date;
}

const CLIENT_NOT_FOUND = 'Client not found for the provided clientId and subscriptionId';

export class SubscriptionService {
  constructor(
    private readonly db: Db,
    private readonly hmac: HmacManager,
    private readonly log: Logger,
  ) {}

  async createClientSubscription(clientId: string, request: ClientSubscriptionRequest): Promise<ClientSubscription> {
    this.log.info(`createClientSubscription clientId:${clientId} eventTypeCount:${request.eventTypes.length}`);
    const existing = await this.findClientByClientId(clientId);
    if (existing) {
      this.log.warn(`duplicate subscription request clientId:${clientId} subscriptionId:${existing.subscription_id}`);
      throw statusError(409, `subscription already exist with ${existing.subscription_id}`);
    }

    const eventTypeIds = await this.validateAndFetchEventTypeIds(request.eventTypes);
    const keyPair = await this.hmac.createAndStoreNewKey();
    const now = new Date();
    const client: ClientRow = {
      client_id: clientId,
      subscription_id: randomUUID(),
      callback_url: request.notificationEndpoint.callbackUrl,
      created_at: now,
      updated_at: now,
    };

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
    });

    this.log.info(`createClientSubscription complete clientId:${clientId} subscriptionId:${client.subscription_id}`);
    return toDto(client, request.eventTypes, keyPair);
  }

  async updateClientSubscription(
    clientId: string,
    subscriptionId: string,
    request: ClientSubscriptionRequest,
  ): Promise<ClientSubscription> {
    this.log.info(`updateClientSubscription clientId:${clientId} subscriptionId:${subscriptionId}`);
    const client = await this.fetchClient(clientId, subscriptionId);
    const eventTypeIds = await this.validateAndFetchEventTypeIds(request.eventTypes);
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
    });
    return toDto(updated, request.eventTypes);
  }

  async getClientSubscription(clientId: string, subscriptionId: string): Promise<ClientSubscription> {
    this.log.info(`getClientSubscription clientId:${clientId} subscriptionId:${subscriptionId}`);
    const client = await this.fetchClient(clientId, subscriptionId);
    const rows = await this.db
      .selectFrom('client_events as ce')
      .innerJoin('event_type as et', 'et.id', 'ce.event_type_id')
      .select('et.event_name')
      .where('ce.subscription_id', '=', subscriptionId)
      .orderBy('et.event_name')
      .execute();
    return toDto(
      client,
      rows.map((row) => row.event_name),
    );
  }

  async deleteClientSubscription(clientId: string, subscriptionId: string): Promise<void> {
    this.log.info(`deleteClientSubscription clientId:${clientId} subscriptionId:${subscriptionId}`);
    await this.fetchClient(clientId, subscriptionId);
    await this.db.transaction().execute(async (tx) => {
      await tx.deleteFrom('client_hmac').where('subscription_id', '=', subscriptionId).execute();
      await tx.deleteFrom('client_events').where('subscription_id', '=', subscriptionId).execute();
      await tx.deleteFrom('client').where('client_id', '=', clientId).execute();
    });
  }

  async rotateSubscriptionSecret(
    clientId: string,
    subscriptionId: string,
    request: RotateSecretRequest,
  ): Promise<HmacCredentials> {
    this.log.info(`rotateSubscriptionSecret clientId:${clientId} subscriptionId:${subscriptionId}`);
    await this.fetchClient(clientId, subscriptionId);
    const existing = await this.db
      .selectFrom('client_hmac')
      .select('key_id')
      .where('subscription_id', '=', subscriptionId)
      .executeTakeFirst();
    if (!existing) throw notFound(`ClientHmac not found for the provided subscriptionId${subscriptionId}`);
    if (existing.key_id !== request.keyId) {
      throw notFound('Provided keyId does not match the current key for this subscription');
    }

    const secret = await this.hmac.rotateSecret(request.keyId);
    await this.db.updateTable('client').set({ updated_at: new Date() }).where('client_id', '=', clientId).execute();
    this.log.info(`rotateSubscriptionSecret complete subscriptionId:${subscriptionId} keyId:${request.keyId}`);
    return { keyId: request.keyId, secret };
  }

  // 404 unless the subscription exists and belongs to the caller.
  async assertSubscriptionExists(clientId: string, subscriptionId: string): Promise<void> {
    await this.fetchClient(clientId, subscriptionId);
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

// ClientSubscriptionMapper: event types sorted, hmac only when a key pair is passed (create).
// Fields in alphabetical order, as Spring Boot 4's Jackson 3 writes them.
function toDto(client: ClientRow, eventTypes: string[], keyPair?: KeyPair): ClientSubscription {
  return {
    clientSubscriptionId: client.subscription_id,
    createdAt: instantString(client.created_at),
    eventTypes: [...eventTypes].sort(),
    ...(keyPair && { hmac: { keyId: keyPair.keyId, secret: keyPair.secret.toString('base64') } }),
    notificationEndpoint: { callbackUrl: client.callback_url },
    updatedAt: instantString(client.updated_at),
  };
}
