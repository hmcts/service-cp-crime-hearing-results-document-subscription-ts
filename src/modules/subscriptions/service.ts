import { randomUUID } from 'node:crypto';
import type { Db } from '../../platform/db/database.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, property } from '../../platform/errors.js';
import type { Logger } from '../../platform/logging.js';
import type { HmacManager, SecretVersion } from '../../platform/secrets/hmac.js';
import type { ClientSubscription, ClientSubscriptionRequest, HmacCredentials } from './schemas.js';

// A subscription is one row in client (one per calling client), its event types in client_events
// and its HMAC key id, with the secret-store version that is the key's active secret, in client_hmac.

// How long a rotation waits, after it has answered for the database, to retire a secret version it
// no longer needs. Retiring is best effort: a version left behind is never read.
const RETIRE_TIMEOUT_MS = 5_000;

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
        // Then the audit message, so that a failed one writes no secret.
        await beforeCommit();
        // The secret is written once the rows are in place and before they commit: a create that
        // loses a race for the client id fails at the insert above and never writes a secret, and a
        // failed write rolls the rows back.
        const secretVersion = await this.hmac.storeKey(keyPair);
        secretStored = true;
        await tx
          .insertInto('client_hmac')
          .values({ subscription_id: client.subscription_id, key_id: keyPair.keyId, secret_version: secretVersion })
          .execute();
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

  // Issues a new secret for the key; the key id stays the same. The new secret is written to the
  // secret store as a new version, and client_hmac.secret_version is switched to it in the same
  // transaction as the rest of the write. Signing reads the version client_hmac names, so until the
  // commit the previous secret is still the active one, and a rotation that fails at any point
  // (audit, secret store, database, commit) leaves it active: the client keeps a working secret and
  // can simply retry. Only once the switch has committed is the previous version retired.
  //
  // Two rotations of one subscription are serialised by the row lock on client_hmac: the second
  // waits for the first to commit, then rotates again. Both succeed and the later secret is the
  // active one, as two sequential rotations would leave it.
  async rotateSubscriptionSecret(
    clientId: string,
    subscriptionId: string,
    keyId: string,
    beforeCommit = NOTHING_BEFORE_COMMIT,
  ): Promise<HmacCredentials> {
    await this.fetchClient(clientId, subscriptionId);
    const current = await this.findKey(subscriptionId);
    if (current?.key_id !== keyId) throw keyMismatch();
    if (current.secret_version === null) await this.recordLatestVersion(subscriptionId, keyId);

    let written: string | undefined;
    let rotation: { secret: string; previous: string };
    try {
      rotation = await this.db.transaction().execute(async (tx) => {
        const locked = await tx
          .selectFrom('client_hmac')
          .select(['key_id', 'secret_version'])
          .where('subscription_id', '=', subscriptionId)
          .forUpdate()
          .executeTakeFirst();
        // Deleted while this request waited for the lock.
        if (locked?.key_id !== keyId) throw keyMismatch();
        // Recorded above, or by the rotation this one waited for.
        const previous = locked.secret_version;
        if (previous === null) throw new Error(`No secret version recorded for key ${keyId}`);
        await tx.updateTable('client').set({ updated_at: new Date() }).where('client_id', '=', clientId).execute();
        // The audit message before the secret, so that a failed one writes nothing.
        await beforeCommit();
        const next = await this.hmac.newSecretVersion(keyId);
        written = next.version;
        await tx
          .updateTable('client_hmac')
          .set({ secret_version: next.version })
          .where('subscription_id', '=', subscriptionId)
          .execute();
        return { secret: next.secret, previous };
      });
    } catch (err) {
      if (written !== undefined) await this.retireUnusedVersion(subscriptionId, keyId, written);
      throw err;
    }
    await this.retire(keyId, rotation.previous, 'replaced');
    this.log.info({ event: 'client_subscription.secret_rotated', subscriptionId, keyId });
    return { keyId, secret: rotation.secret };
  }

  // The active secret of a key, by the version client_hmac records; undefined for an unknown key.
  async activeSecret(keyId: string): Promise<string | undefined> {
    const row = await this.db
      .selectFrom('client_hmac')
      .select('secret_version')
      .where('key_id', '=', keyId)
      .executeTakeFirst();
    return row && this.hmac.activeSecret(keyId, row.secret_version);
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

  private findKey(subscriptionId: string): Promise<{ key_id: string; secret_version: SecretVersion } | undefined> {
    return this.db
      .selectFrom('client_hmac')
      .select(['key_id', 'secret_version'])
      .where('subscription_id', '=', subscriptionId)
      .executeTakeFirst();
  }

  // A key written before client_hmac.secret_version existed, or by the Java service, signs with its
  // latest version. Before a rotation writes a newer one, that version is recorded (and committed),
  // so that the rotation's new version is never used unless its own transaction commits. Two
  // rotations doing this at once record the same version; only the first update applies.
  private async recordLatestVersion(subscriptionId: string, keyId: string): Promise<void> {
    const latest = await this.hmac.latestVersion(keyId);
    if (latest === undefined) throw new Error(`No secret stored for key ${keyId}`);
    await this.db
      .updateTable('client_hmac')
      .set({ secret_version: latest })
      .where('subscription_id', '=', subscriptionId)
      .where('secret_version', 'is', null)
      .execute();
    this.log.info({ event: 'client_subscription.secret_version_recorded', subscriptionId, keyId });
  }

  // A rotation failed after writing its version. If the database does not name that version (the
  // usual case: the transaction rolled back), it is retired; if the commit in fact succeeded and only
  // its acknowledgement was lost, the version is active and is kept. When the database cannot be
  // read, nothing is retired.
  private async retireUnusedVersion(subscriptionId: string, keyId: string, version: string): Promise<void> {
    try {
      if ((await this.findKey(subscriptionId))?.secret_version === version) return;
    } catch (err) {
      this.log.warn({ event: 'client_subscription.secret_version_retire_skipped', keyId, version, err });
      return;
    }
    await this.retire(keyId, version, 'rolled_back');
  }

  // Best effort and bounded: a version left behind is never read, so a failure is only logged.
  private async retire(keyId: string, version: string, reason: 'replaced' | 'rolled_back'): Promise<void> {
    try {
      await withTimeout(this.hmac.retireVersion(keyId, version), RETIRE_TIMEOUT_MS);
      this.log.info({ event: 'client_subscription.secret_version_retired', keyId, version, reason });
    } catch (err) {
      this.log.warn({ event: 'client_subscription.secret_version_retire_failed', keyId, version, reason, err });
    }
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

function keyMismatch(): NotFoundError {
  return new NotFoundError('keyId does not match the key of this subscription');
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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
