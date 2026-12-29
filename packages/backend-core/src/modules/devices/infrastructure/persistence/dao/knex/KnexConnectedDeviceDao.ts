import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import { ConnectedDevice, ConnectedDeviceActionAudit, ConnectedDeviceCommandHistoryItem, ConnectedDeviceConnection, ConnectedDeviceCredential, ConnectedDeviceCommand, ConnectedDeviceEnrollment, ConnectedDeviceEvent, ConnectedDeviceEventDeliveryHealth, ConnectedDeviceEventWatcher, ConnectedDeviceEventWatcherEffectExecution, ConnectedDeviceEventWatcherExecution, ConnectedDeviceMetadata, ConnectedDeviceRuntimeMetadata, ConnectedDeviceTransport } from "../../../../domain/entities/ConnectedDevice.js";
import { ConnectedDeviceEventEvaluationClaim, ConnectedDeviceEventRetentionResult } from "../../../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { ConnectedDeviceDao } from "../ConnectedDeviceDao.js";
import { randomUUID } from "node:crypto";
import type { MediaReferenceRecorder } from "../../../../../../core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js";

// Match JavaScript trim() in the media recorder. SQLite trim() defaults to a
// single space and PostgreSQL character classes vary with database locale.
const mediaIdWhitespace = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006"
  + "\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const nonBlankMediaId = JSON.stringify("[^" + mediaIdWhitespace + "]");

// Test complete JSON values, including nested media objects. A missing payload, an
// empty array or the word "mediaId" in an unrelated field is not an attachment.
function eventHasMedia(db: Knex): Knex.Raw {
  if (db.client.config.client === "pg") {
    return db.raw(
      "COALESCE(jsonb_path_exists(payload, ?::jsonpath) OR jsonb_path_exists(payload, ?::jsonpath), false)",
      [
        `$.** ? (@.mediaId.type() == "string" && @.mediaId like_regex ${nonBlankMediaId})`,
        `$.** ? (@.mediaIds.type() == "array").mediaIds[*] ? (@.type() == "string" && @ like_regex ${nonBlankMediaId})`,
      ],
    );
  }

  return db.raw(`EXISTS (
    SELECT 1 FROM json_tree(CASE WHEN json_valid(payload) THEN payload END) AS field
    WHERE (field.key = 'mediaId' AND field.type = 'text' AND trim(field.value, ?) <> '')
       OR (field.key = 'mediaIds' AND field.type = 'array' AND EXISTS (
         SELECT 1 FROM json_each(field.value) AS item
         WHERE item.type = 'text' AND trim(item.value, ?) <> ''
       ))
  )`, [mediaIdWhitespace, mediaIdWhitespace]);
}

const ONLINE_CONNECTION_STATUSES = ["connecting", "connected"];
const COMMAND_HISTORY_SUMMARY_LIMIT = 240;
const MAX_COMMAND_HISTORY_OFFSET = 10_000;

class ConnectedDeviceEnrollmentClaimConflictError extends Error {}

@injectable()
export class KnexConnectedDeviceDao implements ConnectedDeviceDao {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly knex: Knex,
    @inject(CoreTypes.MediaReferenceRecorder)
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
  ) {}

  async createDevice(device: ConnectedDevice): Promise<ConnectedDevice> {
    await this.knex("connected_devices").insert(this.toDeviceRow(device));
    return device;
  }

  async updateDevice(deviceId: string, userId: string, changes: Partial<ConnectedDevice>): Promise<ConnectedDevice | null> {
    await this.knex("connected_devices")
      .where({ id: deviceId, userId })
      .update(this.toDeviceRow(changes));
    return this.findDeviceById(userId, deviceId);
  }

  async deleteDevice(deviceId: string, userId: string): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const eventIds = await trx('connected_device_events').where({ deviceId, userId }).select('id');
      for (const row of eventIds) {
        await this.mediaReferenceRecorder.deleteReferences(trx, 'connected_device_event', String(row.id));
      }
      const deleted = await trx("connected_devices").where({ id: deviceId, userId }).delete();
      return deleted > 0;
    });
  }

  async findDeviceById(userId: string, deviceId: string): Promise<ConnectedDevice | null> {
    const row = await this.knex("connected_devices").where({ id: deviceId, userId }).first();
    return row ? this.fromDeviceRow(row) : null;
  }

  async listDevices(userId: string): Promise<ConnectedDevice[]> {
    const rows = await this.knex("connected_devices")
      .where({ userId })
      .orderBy("updatedAt", "desc");
    return rows.map(row => this.fromDeviceRow(row));
  }

  async createConnection(connection: ConnectedDeviceConnection): Promise<ConnectedDeviceConnection> {
    await this.knex("connected_device_connections").insert(this.toConnectionRow(connection));
    return connection;
  }

  async activateLocalAgentConnection(
    connection: ConnectedDeviceConnection,
  ): Promise<ConnectedDeviceConnection | null> {
    if (!connection.deviceId) return null;
    const ownerGeneration = connection.ownerGeneration ?? 0;

    return this.knex.transaction(async trx => {
      await this.lockDevice(trx, connection.userId, connection.deviceId!);
      const existing = await trx("connected_device_connections")
        .where({ sessionId: connection.sessionId })
        .first();

      let previousRuntime = existing
        ? this.fromConnectionRow(existing).metadata?.runtime
        : undefined;
      if (!previousRuntime) {
        const previous = await trx("connected_device_connections")
            .where({ userId: connection.userId, deviceId: connection.deviceId })
            .whereNot({ sessionId: connection.sessionId })
            .orderBy("updatedAt", "desc")
            .first();
        previousRuntime = previous
          ? this.fromConnectionRow(previous).metadata?.runtime
          : undefined;
      }
      if (!this.runtimeBindingMatches(previousRuntime, connection.metadata?.runtime)) {
        return null;
      }

      if (existing && Number(existing.ownerGeneration ?? 0) > ownerGeneration) {
        return null;
      }

      if (existing) {
        const updated = await trx("connected_device_connections")
          .where({ sessionId: connection.sessionId })
          .andWhere("ownerGeneration", "<=", ownerGeneration)
          .whereNot({ status: "revoked" })
          .update(this.toConnectionRow(connection));
        if (updated === 0) return null;
      } else {
        await trx("connected_device_connections").insert(this.toConnectionRow(connection));
      }

      const deviceUpdated = await trx("connected_devices")
        .where({ id: connection.deviceId, userId: connection.userId })
        .whereNot({ status: "revoked" })
        .update({
          status: "online",
          lastSeenAt: connection.lastHeartbeatAt ?? connection.updatedAt,
          updatedAt: connection.updatedAt,
        });
      if (deviceUpdated === 0) return null;

      const row = await trx("connected_device_connections")
        .where({ sessionId: connection.sessionId, ownerGeneration })
        .first();
      return row ? this.fromConnectionRow(row) : null;
    });
  }

  private runtimeBindingMatches(
    previous: ConnectedDeviceRuntimeMetadata | undefined,
    current: ConnectedDeviceRuntimeMetadata | undefined,
  ): boolean {
    if (!previous) return true;
    return Boolean(
      current?.name === previous.name
      && current.instance === previous.instance
      && current.executionIdentity === previous.executionIdentity,
    );
  }

  async touchLocalAgentConnection(
    sessionId: string,
    ownerGeneration: number,
    heartbeatAt: Date,
    eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth,
  ): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const candidate = await trx("connected_device_connections")
        .where({ sessionId, ownerGeneration })
        .whereNot({ status: "revoked" })
        .first();
      if (!candidate) return false;

      if (candidate.deviceId) {
        await this.lockDevice(trx, candidate.userId, candidate.deviceId);
      }
      const metadata = eventDeliveryHealth
        ? {
            ...this.parseJson<ConnectedDeviceMetadata>(candidate.metadata, {}),
            eventDeliveryHealth,
          }
        : undefined;
      const updated = await trx("connected_device_connections")
        .where({ sessionId, ownerGeneration })
        .whereNot({ status: "revoked" })
        .update({
          status: "connected",
          lastHeartbeatAt: heartbeatAt,
          disconnectedAt: null,
          ...(metadata ? { metadata: this.stringifyJson(metadata) } : {}),
          updatedAt: heartbeatAt,
        });
      if (updated === 0) return false;

      const connection = this.fromConnectionRow(candidate);
      const deviceRow = candidate.deviceId
        ? await trx("connected_devices")
            .where({ id: candidate.deviceId, userId: candidate.userId })
            .first()
        : undefined;
      const restoredActionAvailability = deviceRow
        ? this.restoreLegacyOfflineActionAvailability(
            this.fromDeviceRow(deviceRow),
            connection,
            heartbeatAt,
          )
        : undefined;
      await trx("connected_devices")
        .where({ id: candidate.deviceId, userId: candidate.userId })
        .whereNot({ status: "revoked" })
        .update({
          status: "online",
          lastSeenAt: heartbeatAt,
          ...(restoredActionAvailability
            ? this.toDeviceRow({ actionAvailability: restoredActionAvailability })
            : {}),
          updatedAt: heartbeatAt,
        });
      return true;
    });
  }

  async disconnectLocalAgentConnection(
    sessionId: string,
    ownerGeneration: number,
    disconnectedAt: Date,
  ): Promise<boolean> {
    return this.disconnectConnectionWithAuthority({
      sessionId,
      ownerGeneration,
      disconnectedAt,
    });
  }

  async deleteConnectionBySessionId(sessionId: string): Promise<void> {
    await this.knex("connected_device_connections").where({ sessionId }).delete();
  }

  async updateConnectionBySessionId(sessionId: string, changes: Partial<ConnectedDeviceConnection>): Promise<ConnectedDeviceConnection | null> {
    await this.knex("connected_device_connections")
      .where({ sessionId })
      .update(this.toConnectionRow(changes));
    return this.findConnectionBySessionId(sessionId);
  }

  async findConnectionBySessionId(sessionId: string): Promise<ConnectedDeviceConnection | null> {
    const row = await this.knex("connected_device_connections").where({ sessionId }).first();
    return row ? this.fromConnectionRow(row) : null;
  }

  async listStaleConnectedConnections(cutoff: Date): Promise<ConnectedDeviceConnection[]> {
    const rows = await this.knex("connected_device_connections")
      .where({ status: "connected" })
      .andWhere((builder) => {
        builder
          .where("lastHeartbeatAt", "<", cutoff)
          .orWhere((nested) => {
            nested.whereNull("lastHeartbeatAt").andWhere("updatedAt", "<", cutoff);
          });
      });

    return rows.map(row => this.fromConnectionRow(row));
  }

  async listConnectionsForUser(userId: string): Promise<ConnectedDeviceConnection[]> {
    const rows = await this.knex("connected_device_connections")
      .where({ userId })
      .orderBy("createdAt", "desc")
      .orderBy("sessionId", "asc");
    return rows.map(row => this.fromConnectionRow(row));
  }

  async markStaleConnectedConnectionsDisconnected(
    cutoff: Date,
    disconnectedAt: Date,
  ): Promise<ConnectedDeviceConnection[]> {
    const candidates = await this.knex("connected_device_connections")
      .where({ status: "connected" })
      .andWhere(builder => {
        builder
          .where("lastHeartbeatAt", "<", cutoff)
          .orWhere(nested => {
            nested.whereNull("lastHeartbeatAt").andWhere("updatedAt", "<", cutoff);
          });
      });

    const disconnected: ConnectedDeviceConnection[] = [];
    for (const row of candidates) {
      const changed = await this.disconnectConnectionWithAuthority({
        sessionId: row.sessionId,
        ownerGeneration: Number(row.ownerGeneration ?? 0),
        disconnectedAt,
        staleBefore: cutoff,
      });
      if (changed) {
        const current = await this.findConnectionBySessionId(row.sessionId);
        if (current) disconnected.push(current);
      }
    }
    await this.expirePendingConnectionsAndReconcilePresence(disconnectedAt);
    return disconnected;
  }

  async tryAcquireLivenessSweepLease(input: {
    ownerId: string;
    now: Date;
    expiresAt: Date;
  }): Promise<boolean> {
    await this.knex("connected_device_liveness_leases")
      .insert({
        leaseKey: "global",
        ownerId: input.ownerId,
        expiresAt: input.expiresAt,
        updatedAt: input.now,
      })
      .onConflict("leaseKey")
      .merge({
        ownerId: input.ownerId,
        expiresAt: input.expiresAt,
        updatedAt: input.now,
      })
      .where("connected_device_liveness_leases.expiresAt", "<=", input.now);

    const lease = await this.knex("connected_device_liveness_leases")
      .where({ leaseKey: "global" })
      .first();
    return lease?.ownerId === input.ownerId
      && new Date(lease.expiresAt).getTime() === input.expiresAt.getTime();
  }

  async releaseLivenessSweepLease(ownerId: string): Promise<void> {
    await this.knex("connected_device_liveness_leases")
      .where({ leaseKey: "global", ownerId })
      .delete();
  }

  async listConnections(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]> {
    const rows = await this.knex("connected_device_connections")
      .where({ userId, deviceId })
      .orderBy("createdAt", "desc");
    return rows.map(row => this.fromConnectionRow(row));
  }

  async listConnectedConnectionsForUser(userId: string): Promise<ConnectedDeviceConnection[]> {
    const rows = await this.knex("connected_device_connections")
      .where({ userId, status: "connected" })
      .orderBy("updatedAt", "desc")
      .orderBy("sessionId", "asc");
    return rows.map(row => this.fromConnectionRow(row));
  }

  async listLatestConnectionsForDevices(userId: string, deviceIds: string[]): Promise<Map<string, ConnectedDeviceConnection>> {
    if (deviceIds.length === 0) {
      return new Map();
    }

    const rows = await this.knex("connected_device_connections")
      .where({ userId })
      .whereIn("deviceId", deviceIds)
      .orderBy("deviceId", "asc")
      .orderBy("createdAt", "desc");

    const latestConnections = new Map<string, ConnectedDeviceConnection>();
    for (const row of rows) {
      const connection = this.fromConnectionRow(row);
      if (connection.deviceId && !latestConnections.has(connection.deviceId)) {
        latestConnections.set(connection.deviceId, connection);
      }
    }

    return latestConnections;
  }

  async listActiveConnectionsForDevice(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]> {
    const rows = await this.knex("connected_device_connections")
      .where({ userId, deviceId })
      .andWhere(builder => {
        builder
          .whereIn("status", ONLINE_CONNECTION_STATUSES)
          .orWhere(pending => pending
            .where({ status: "pending" })
            .andWhere(expiry => expiry
              .whereNull("expiresAt")
              .orWhere("expiresAt", ">", new Date())));
      })
      .orderBy("createdAt", "desc");
    return rows.map(row => this.fromConnectionRow(row));
  }

  async createCredential(credential: ConnectedDeviceCredential): Promise<ConnectedDeviceCredential> {
    await this.knex("connected_device_credentials").insert(this.toCredentialRow(credential));
    return credential;
  }

  async updateCredential(credentialId: string, changes: Partial<ConnectedDeviceCredential>): Promise<ConnectedDeviceCredential | null> {
    await this.knex("connected_device_credentials")
      .where({ id: credentialId })
      .update(this.toCredentialRow(changes));
    const row = await this.knex("connected_device_credentials").where({ id: credentialId }).first();
    return row ? this.fromCredentialRow(row) : null;
  }

  async findCredentialByPrefix(keyPrefix: string): Promise<ConnectedDeviceCredential | null> {
    const row = await this.knex("connected_device_credentials").where({ keyPrefix }).first();
    return row ? this.fromCredentialRow(row) : null;
  }

  async listActiveCredentialsForDevice(userId: string, deviceId: string): Promise<ConnectedDeviceCredential[]> {
    const rows = await this.knex("connected_device_credentials")
      .where({ userId, deviceId })
      .whereNull("revokedAt")
      .andWhere((builder) => {
        builder.whereNull("expiresAt").orWhere("expiresAt", ">", new Date());
      })
      .orderBy("createdAt", "desc");
    return rows.map(row => this.fromCredentialRow(row));
  }

  async listMqttCredentialsNeedingBrokerRevocation(now: Date, limit: number): Promise<ConnectedDeviceCredential[]> {
    const boundedLimit = Math.max(1, Math.min(limit, 500));
    const rows = await this.knex("connected_device_credentials")
      .where({ transport: "mqtt" })
      .whereNotNull("brokerCredentialId")
      .whereNull("brokerRevokedAt")
      .andWhere((builder) => {
        builder.whereNotNull("revokedAt").orWhere((pending) => {
          pending
            .where({ activationStatus: "pending" })
            .whereNotNull("expiresAt")
            .andWhere("expiresAt", "<=", now);
        });
      })
      .orderBy("updatedAt", "asc")
      .limit(boundedLimit);
    return rows.map(row => this.fromCredentialRow(row));
  }

  async activateCredentialAndRevokeOthers(input: {
    credentialId: string;
    userId: string;
    deviceId: string;
    activatedAt: Date;
  }): Promise<{ credential: ConnectedDeviceCredential; revoked: ConnectedDeviceCredential[] } | null> {
    return this.knex.transaction(async trx => {
      const selected = await trx("connected_device_credentials")
        .where({ id: input.credentialId, userId: input.userId, deviceId: input.deviceId })
        .forUpdate()
        .first();
      if (!selected || selected.revokedAt || selected.activationStatus !== "pending"
        || (selected.expiresAt && new Date(selected.expiresAt) <= input.activatedAt)) return null;
      const revokedRows = await trx("connected_device_credentials")
        .where({ userId: input.userId, deviceId: input.deviceId })
        .whereNot({ id: input.credentialId })
        .whereNull("revokedAt")
        .forUpdate();
      await trx("connected_device_credentials")
        .where({ id: input.credentialId })
        .update({ activationStatus: "active", activatedAt: input.activatedAt, expiresAt: null, updatedAt: input.activatedAt });
      if (revokedRows.length > 0) {
        await trx("connected_device_credentials")
          .whereIn("id", revokedRows.map(row => row.id))
          .update({ revokedAt: input.activatedAt, rotatedAt: input.activatedAt, updatedAt: input.activatedAt });
      }
      const activated = await trx("connected_device_credentials").where({ id: input.credentialId }).first();
      return {
        credential: this.fromCredentialRow(activated),
        revoked: revokedRows.map(row => this.fromCredentialRow({
          ...row,
          revokedAt: input.activatedAt,
          rotatedAt: input.activatedAt,
          updatedAt: input.activatedAt,
        })),
      };
    });
  }

  async revokeActiveCredentialsForDevice(userId: string, deviceId: string, revokedAt: Date, exceptCredentialId?: string): Promise<number> {
    const query = this.knex("connected_device_credentials")
      .where({ userId, deviceId })
      .whereNull("revokedAt");

    if (exceptCredentialId) {
      query.andWhereNot({ id: exceptCredentialId });
    }

    return query.update({
      revokedAt,
      rotatedAt: revokedAt,
      updatedAt: revokedAt,
    });
  }

  async createEnrollment(enrollment: ConnectedDeviceEnrollment): Promise<ConnectedDeviceEnrollment> {
    await this.knex("connected_device_enrollments").insert(this.toEnrollmentRow(enrollment));
    return enrollment;
  }

  async findDeviceByGlobalId(deviceId: string): Promise<ConnectedDevice | null> {
    const row = await this.knex("connected_devices").where({ id: deviceId }).first();
    return row ? this.fromDeviceRow(row) : null;
  }

  async consumeEnrollmentAndCreateDevice(input: {
    enrollmentId: string;
    consumedAt: Date;
    device: ConnectedDevice;
    credential: ConnectedDeviceCredential;
  }): Promise<{ enrollment: ConnectedDeviceEnrollment; device: ConnectedDevice; credential: ConnectedDeviceCredential } | null> {
    try {
      return await this.knex.transaction(async trx => {
        const enrollment = await trx("connected_device_enrollments")
          .where({ id: input.enrollmentId, status: "pending" })
          .whereNull("lockedAt")
          .whereNull("consumedAt")
          .forUpdate()
          .first();
        if (!enrollment) return null;

        await trx("connected_devices").insert(this.toDeviceRow(input.device));
        await trx("connected_device_credentials").insert(this.toCredentialRow(input.credential));

        const changed = await trx("connected_device_enrollments")
          .where({ id: input.enrollmentId, status: "pending" })
          .whereNull("lockedAt")
          .whereNull("consumedAt")
          .update({
            status: "consumed",
            consumedAt: input.consumedAt,
            deviceId: input.device.id,
            credentialId: input.credential.id,
            updatedAt: input.consumedAt,
          });
        if (changed !== 1) throw new ConnectedDeviceEnrollmentClaimConflictError();

        const row = await trx("connected_device_enrollments")
          .where({ id: input.enrollmentId })
          .first();
        if (!row) throw new Error("Consumed connected-device enrollment could not be reloaded");
        return {
          enrollment: this.fromEnrollmentRow(row),
          device: input.device,
          credential: input.credential,
        };
      });
    } catch (error) {
      if (error instanceof ConnectedDeviceEnrollmentClaimConflictError) return null;
      throw error;
    }
  }

  async updateEnrollment(enrollmentId: string, changes: Partial<ConnectedDeviceEnrollment>): Promise<ConnectedDeviceEnrollment | null> {
    await this.knex("connected_device_enrollments")
      .where({ id: enrollmentId })
      .update(this.toEnrollmentRow(changes));
    const row = await this.knex("connected_device_enrollments").where({ id: enrollmentId }).first();
    return row ? this.fromEnrollmentRow(row) : null;
  }

  async findEnrollmentById(userId: string, enrollmentId: string): Promise<ConnectedDeviceEnrollment | null> {
    const row = await this.knex("connected_device_enrollments")
      .where({ id: enrollmentId, userId })
      .first();
    return row ? this.fromEnrollmentRow(row) : null;
  }

  async findEnrollmentByLookupHash(userCodeLookupHash: string): Promise<ConnectedDeviceEnrollment | null> {
    const row = await this.knex("connected_device_enrollments")
      .where({ userCodeLookupHash })
      .first();
    return row ? this.fromEnrollmentRow(row) : null;
  }

  async claimPendingEnrollment(enrollmentId: string, changes: Partial<ConnectedDeviceEnrollment>): Promise<ConnectedDeviceEnrollment | null> {
    const rows = await this.knex("connected_device_enrollments")
      .where({ id: enrollmentId, status: "pending" })
      .whereNull("lockedAt")
      .whereNull("consumedAt")
      .update(this.toEnrollmentRow(changes))
      .returning("*");
    return rows[0] ? this.fromEnrollmentRow(rows[0]) : null;
  }

  async touchCredentialLastUsedAt(credentialId: string, lastUsedAt: Date): Promise<boolean> {
    const updated = await this.knex("connected_device_credentials")
      .where({ id: credentialId })
      .whereNull("revokedAt")
      .andWhere(builder => builder.whereNull("lastUsedAt").orWhere("lastUsedAt", "<", lastUsedAt))
      .update({ lastUsedAt, updatedAt: lastUsedAt });
    return updated > 0;
  }

  async recordEnrollmentRedeemAttempt(input: {
    enrollmentId: string;
    attemptedAt: Date;
    maximumAttempts: number;
    status?: ConnectedDeviceEnrollment["status"];
  }): Promise<ConnectedDeviceEnrollment | null> {
    const nextAttemptCount = this.knex.raw('COALESCE("redeemAttemptCount", 0) + 1');
    const rows = await this.knex("connected_device_enrollments")
      .where({ id: input.enrollmentId, status: "pending" })
      .whereNull("lockedAt")
      .whereNull("consumedAt")
      .update({
        ...(input.status ? { status: input.status } : {}),
        redeemAttemptCount: nextAttemptCount,
        lastRedeemAttemptAt: input.attemptedAt,
        lockedAt: this.knex.raw(
          'CASE WHEN COALESCE("redeemAttemptCount", 0) + 1 >= ? THEN ? ELSE "lockedAt" END',
          [input.maximumAttempts, input.attemptedAt],
        ),
        updatedAt: input.attemptedAt,
      })
      .returning("*");
    return rows[0] ? this.fromEnrollmentRow(rows[0]) : null;
  }

  async listEnrollments(userId: string, options: { limit?: number; offset?: number; status?: string } = {}): Promise<ConnectedDeviceEnrollment[]> {
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(options.limit!, 100)) : 50;
    const offset = Number.isFinite(options.offset) ? Math.max(0, options.offset!) : 0;
    const query = this.knex("connected_device_enrollments")
      .where({ userId })
      .orderBy("createdAt", "desc")
      .limit(limit)
      .offset(offset);

    if (options.status) {
      query.andWhere({ status: options.status });
    }

    const rows = await query;
    return rows.map(row => this.fromEnrollmentRow(row));
  }

  async createAudit(audit: ConnectedDeviceActionAudit): Promise<ConnectedDeviceActionAudit> {
    await this.knex("connected_device_action_audits").insert(this.toAuditRow(audit));
    return audit;
  }

  async updateAudit(auditId: string, changes: Partial<ConnectedDeviceActionAudit>): Promise<ConnectedDeviceActionAudit | null> {
    await this.knex("connected_device_action_audits")
      .where({ id: auditId })
      .update(this.toAuditRow(changes));
    const row = await this.knex("connected_device_action_audits").where({ id: auditId }).first();
    return row ? this.fromAuditRow(row) : null;
  }

  async listAudit(userId: string, deviceId: string, options: { limit?: number; offset?: number } = {}): Promise<ConnectedDeviceActionAudit[]> {
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(options.limit!, 100)) : 50;
    const offset = Number.isFinite(options.offset) ? Math.max(0, options.offset!) : 0;
    const rows = await this.knex("connected_device_action_audits")
      .where({ userId, deviceId })
      .orderBy("requestedAt", "desc")
      .limit(limit)
      .offset(offset);
    return rows.map(row => this.fromAuditRow(row));
  }

  async createEvent(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEvent> {
    await this.knex.transaction(async trx => {
      await trx("connected_device_events").insert(this.toEventRow(event));
      await this.mediaReferenceRecorder.addReferences(trx, 'connected_device_event', event.id, event.payload);
    });
    return event;
  }

  async createEventWithEvaluation(
    event: ConnectedDeviceEvent,
  ): Promise<ConnectedDeviceEvent> {
    await this.knex.transaction(async trx => {
      await trx("connected_device_events").insert(this.toEventRow(event));
      await this.sequenceEvent(trx, event);
      await trx("connected_device_event_evaluations").insert({
        eventId: event.id,
        status: "pending",
        attempts: 0,
        createdAt: event.receivedAt,
        updatedAt: event.receivedAt,
      });
      await this.mediaReferenceRecorder.addReferences(trx, 'connected_device_event', event.id, event.payload);
    });
    return event;
  }

  async ingestEventWithEvaluation(event: ConnectedDeviceEvent) {
    if (!event.sourceEventId) {
      return { status: "accepted" as const, event: await this.createEventWithEvaluation(event) };
    }

    return this.knex.transaction(async trx => {
      await trx("connected_device_events")
        .insert(this.toEventRow(event))
        .onConflict(["deviceId", "sourceEventId"])
        .ignore();
      const row = await trx("connected_device_events")
        .where({ deviceId: event.deviceId, sourceEventId: event.sourceEventId })
        .first();
      if (!row) throw new Error("Connected-device event ingestion did not produce a canonical row");
      const existing = this.fromEventRow(row);
      if (existing.id !== event.id) {
        return existing.sourceEventHash === event.sourceEventHash
          ? { status: "duplicate" as const, event: existing }
          : { status: "conflict" as const };
      }
      await this.sequenceEvent(trx, event);
      await trx("connected_device_event_evaluations").insert({
        eventId: event.id,
        status: "pending",
        attempts: 0,
        createdAt: event.receivedAt,
        updatedAt: event.receivedAt,
      });
      await this.mediaReferenceRecorder.addReferences(trx, "connected_device_event", event.id, event.payload);
      return { status: "accepted" as const, event };
    });
  }

  async findEventById(eventId: string): Promise<ConnectedDeviceEvent | null> {
    const row = await this.knex("connected_device_events")
      .where({ id: eventId })
      .first();
    return row ? this.fromEventRow(row) : null;
  }

  private async sequenceEvent(trx: Knex.Transaction, event: ConnectedDeviceEvent): Promise<void> {
    const device = { id: event.deviceId, userId: event.userId };
    await trx('connected_devices').where(device).increment('eventSequence', 1);
    const source = await trx('connected_devices').where(device).first('eventSequence');
    if (!source) throw new Error('Device event source disappeared during admission');
    await trx('connected_device_events').where({ id: event.id }).update({ sourceSequence: source.eventSequence });
  }

  async claimEventEvaluations(input: {
    ownerId: string;
    limit: number;
    now: Date;
    leaseDurationMs: number;
  }): Promise<ConnectedDeviceEventEvaluationClaim> {
    return this.knex.transaction(async trx => {
      let query = trx("connected_device_event_evaluations")
        .select("eventId")
        .whereIn("status", ["pending", "processing"])
        .andWhere(builder => {
          builder
            .whereNull("nextAttemptAt")
            .orWhere("nextAttemptAt", "<=", input.now);
        })
        .andWhere(builder => {
          builder
            .whereNull("leaseExpiresAt")
            .orWhere("leaseExpiresAt", "<=", input.now);
        })
        .orderBy("createdAt", "asc")
        .limit(Math.max(1, Math.min(input.limit, 500)));
      if (this.knex.client.config.client === "pg") {
        query = query.forUpdate().skipLocked();
      }
      const rows = await query;
      return this.claimEventEvaluationRows(
        trx,
        rows.map(row => row.eventId),
        input,
      );
    });
  }

  async claimEventEvaluationById(input: {
    eventId: string;
    ownerId: string;
    now: Date;
    leaseDurationMs: number;
  }): Promise<ConnectedDeviceEventEvaluationClaim> {
    return this.knex.transaction(trx => this.claimEventEvaluationRows(
      trx,
      [input.eventId],
      input,
    ));
  }

  async completeEventEvaluations(
    eventIds: string[],
    leaseToken: string,
    completedAt: Date,
  ): Promise<number> {
    if (eventIds.length === 0) return 0;
    return this.knex("connected_device_event_evaluations")
      .whereIn("eventId", eventIds)
      .where({ leaseToken })
      .update({
        status: "completed",
        leaseToken: null,
        leaseExpiresAt: null,
        lastError: null,
        completedAt,
        updatedAt: completedAt,
      });
  }

  async renewEventEvaluationLease(
    eventIds: string[],
    leaseToken: string,
    leaseExpiresAt: Date,
  ): Promise<number> {
    if (eventIds.length === 0) return 0;
    return this.knex("connected_device_event_evaluations")
      .whereIn("eventId", eventIds)
      .where({ status: "processing", leaseToken })
      .update({
        leaseExpiresAt,
        updatedAt: new Date(),
      });
  }

  async deferEventEvaluation(input: {
    eventId: string;
    leaseToken: string;
    nextAttemptAt: Date;
    sanitizedError: string;
  }): Promise<number> {
    return this.knex("connected_device_event_evaluations")
      .where({ eventId: input.eventId, leaseToken: input.leaseToken })
      .update({
        status: "pending",
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: input.nextAttemptAt,
        lastError: input.sanitizedError.slice(0, 255),
        updatedAt: new Date(),
      });
  }

  async listUserEvents(userId: string, options: { limit?: number; offset?: number; eventType?: string; severity?: string; hasMedia?: boolean; from?: Date; to?: Date } = {}): Promise<ConnectedDeviceEvent[]> {
    const query = this.createEventListQuery(options).where({ userId });
    const rows = await query;
    return rows.map(row => this.fromEventRow(row));
  }

  async listEvents(userId: string, deviceId: string, options: { limit?: number; offset?: number; eventType?: string; severity?: string; hasMedia?: boolean; from?: Date; to?: Date } = {}): Promise<ConnectedDeviceEvent[]> {
    const query = this.createEventListQuery(options).where({ userId, deviceId });
    const rows = await query;
    return rows.map(row => this.fromEventRow(row));
  }

  async listLatestEventsForDevices(userId: string, deviceIds: string[], options: { severities?: string[] } = {}): Promise<Map<string, ConnectedDeviceEvent>> {
    if (deviceIds.length === 0) {
      return new Map();
    }

    const baseQuery = this.knex("connected_device_events")
      .select("*")
      .select(this.knex.raw(
        "row_number() over (partition by ?? order by ?? desc, ?? desc) as ??",
        ["deviceId", "receivedAt", "id", "__rowNumber"],
      ))
      .where({ userId })
      .whereIn("deviceId", deviceIds);

    if (options.severities?.length) {
      baseQuery.whereIn("severity", options.severities);
    }

    const rows = await this.knex
      .select("*")
      .from(baseQuery.as("latest_device_events"))
      .where("__rowNumber", 1);

    const latest = new Map<string, ConnectedDeviceEvent>();
    for (const row of rows) {
      const { __rowNumber, ...eventRow } = row;
      const event = this.fromEventRow(eventRow);
      latest.set(event.deviceId, event);
    }
    return latest;
  }

  async countActiveConnectionsForDevices(userId: string, deviceIds: string[]): Promise<Map<string, number>> {
    if (deviceIds.length === 0) {
      return new Map();
    }

    const rows = await this.knex("connected_device_connections")
      .select("deviceId")
      .count<{ deviceId: string; count: string | number }[]>({ count: "*" })
      .where({ userId })
      .whereIn("deviceId", deviceIds)
      .whereIn("status", ONLINE_CONNECTION_STATUSES)
      .groupBy("deviceId");
    return this.countRowsToMap(rows);
  }

  async countConnectionsSinceForDevices(userId: string, deviceIds: string[], since: Date): Promise<Map<string, number>> {
    if (deviceIds.length === 0) {
      return new Map();
    }

    const rows = await this.knex("connected_device_connections")
      .select("deviceId")
      .count<{ deviceId: string; count: string | number }[]>({ count: "*" })
      .where({ userId })
      .whereIn("deviceId", deviceIds)
      .andWhere("connectedAt", ">=", since)
      .groupBy("deviceId");
    return this.countRowsToMap(rows);
  }

  async pruneEvents(options: { olderThan?: Date; maxEventsPerDevice?: number; batchSize?: number; maxBatches?: number; abortSignal?: AbortSignal }): Promise<ConnectedDeviceEventRetentionResult> {
    const batchSize = this.retentionLimit(options.batchSize, 1_000, 10_000);
    const maxBatches = this.retentionLimit(options.maxBatches, 10, 100);
    const deletedOldEvents = options.olderThan
      ? await this.pruneEventsOlderThan(
          options.olderThan,
          batchSize,
          maxBatches,
          options.abortSignal,
        )
      : 0;
    const deletedOverflowEvents = options.maxEventsPerDevice
      ? await this.pruneEventOverflow(
          options.maxEventsPerDevice,
          batchSize,
          maxBatches,
          options.abortSignal,
        )
      : 0;

    return { deletedOldEvents, deletedOverflowEvents };
  }

  private retentionLimit(
    value: number | undefined,
    fallback: number,
    maximum: number,
  ): number {
    return Number.isFinite(value)
      ? Math.max(1, Math.min(value!, maximum))
      : fallback;
  }

  private async pruneEventsOlderThan(
    olderThan: Date,
    batchSize: number,
    maxBatches: number,
    abortSignal?: AbortSignal,
  ): Promise<number> {
    let deleted = 0;
    for (let batch = 0; batch < maxBatches; batch += 1) {
      abortSignal?.throwIfAborted();
      const ids = await this.knex("connected_device_events")
        .select("id")
        .where("receivedAt", "<", olderThan)
        .orderBy("receivedAt", "asc")
        .limit(batchSize);
      if (ids.length === 0) break;
      deleted += await this.deleteEventsWithReferences(ids.map(row => String(row.id)));
    }
    return deleted;
  }

  private async pruneEventOverflow(
    maxEventsPerDevice: number,
    batchSize: number,
    maxBatches: number,
    abortSignal?: AbortSignal,
  ): Promise<number> {
    if (maxEventsPerDevice <= 0) return 0;

    const deviceRows = await this.knex("connected_device_events")
      .distinct("deviceId");
    let deleted = 0;
    let batches = 0;
    for (const row of deviceRows) {
      abortSignal?.throwIfAborted();
      if (batches >= maxBatches) break;
      const overflowIds = await this.knex("connected_device_events")
        .select("id")
        .where({ deviceId: row.deviceId })
        .orderBy("receivedAt", "desc")
        .offset(maxEventsPerDevice)
        .limit(batchSize);
      if (overflowIds.length === 0) continue;
      deleted += await this.deleteEventsWithReferences(overflowIds.map(item => String(item.id)));
      batches += 1;
    }
    return deleted;
  }

  private async deleteEventsWithReferences(eventIds: string[]): Promise<number> {
    if (eventIds.length === 0) return 0;
    return await this.knex.transaction(async trx => {
      for (const eventId of eventIds) {
        await this.mediaReferenceRecorder.deleteReferences(trx, 'connected_device_event', eventId);
      }
      const deleted = await trx('connected_device_events').whereIn('id', eventIds).delete();
      return Number(deleted ?? 0);
    });
  }

  async createCommand(command: ConnectedDeviceCommand): Promise<ConnectedDeviceCommand> {
    await this.knex("connected_device_commands").insert(this.toEmbeddedCommandRow(command));
    return command;
  }

  async findCommandById(commandId: string): Promise<ConnectedDeviceCommand | null> {
    const row = await this.knex("connected_device_commands")
      .where({ id: commandId })
      .first();
    return row ? this.fromEmbeddedCommandRow(row) : null;
  }

  async listCommandHistory(userId: string, options: { deviceId?: string; status?: string; statusGroup?: "attention"; action?: string; runtimeKind?: string; from?: Date; to?: Date; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceCommandHistoryItem[]> {
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(options.limit!, 100)) : 50;
    const offset = Number.isFinite(options.offset) ? Math.max(0, Math.min(options.offset!, MAX_COMMAND_HISTORY_OFFSET)) : 0;
    const fetchLimit = limit + offset;

    const auditQuery = this.knex("connected_device_action_audits as audit")
      .leftJoin("connected_devices as device", "audit.deviceId", "device.id")
      .select([
        "audit.id",
        "audit.deviceId",
        "audit.runtimeKind",
        "audit.action",
        "audit.status",
        "audit.requestedAt",
        "audit.completedAt",
        "audit.error",
        "device.label as deviceLabel",
        "device.deviceName as deviceName",
        "device.transport as transport",
      ])
      .where("audit.userId", userId)
      .orderBy("audit.requestedAt", "desc")
      .limit(fetchLimit);

    this.applyHistoryTimeRange(auditQuery, "audit.requestedAt", options);
    this.applyHistoryAttentionFilter(auditQuery, "audit.status", options.statusGroup);

    if (options.deviceId) auditQuery.andWhere("audit.deviceId", options.deviceId);
    if (options.status) auditQuery.andWhere("audit.status", options.status);
    if (options.action) auditQuery.andWhere("audit.action", options.action);
    if (options.runtimeKind) auditQuery.andWhere("audit.runtimeKind", options.runtimeKind);

    const commandQuery = this.knex("connected_device_commands as command")
      .leftJoin("connected_devices as device", "command.deviceId", "device.id")
      .select([
        "command.id",
        "command.deviceId",
        "command.actionAuditId",
        "command.action",
        "command.status",
        "command.outcomeCertainty",
        "command.attemptCount",
        "command.deliveredAt",
        "command.completedAt",
        "command.expiresAt",
        "command.resultPayload",
        "command.lastError",
        "command.createdAt",
        "device.label as deviceLabel",
        "device.deviceName as deviceName",
        "device.runtimeKind as runtimeKind",
        "device.transport as transport",
      ])
      .where("command.userId", userId)
      .orderBy("command.createdAt", "desc")
      .limit(fetchLimit);

    this.applyHistoryTimeRange(commandQuery, "command.createdAt", options);
    this.applyHistoryAttentionFilter(commandQuery, "command.status", options.statusGroup);

    if (options.deviceId) commandQuery.andWhere("command.deviceId", options.deviceId);
    if (options.status) commandQuery.andWhere("command.status", options.status);
    if (options.action) commandQuery.andWhere("command.action", options.action);
    if (options.runtimeKind) commandQuery.andWhere("device.runtimeKind", options.runtimeKind);

    const [auditRows, commandRows] = await Promise.all([auditQuery, commandQuery]);
    const items = [
      ...auditRows.map(row => this.fromAuditHistoryRow(row)),
      ...commandRows.map(row => this.fromDeviceCommandHistoryRow(row)),
    ].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

    return items.slice(offset, offset + limit);
  }

  async leaseCommandsForDevice(input: {
    userId: string;
    deviceId: string;
    transport: ConnectedDeviceTransport;
    limit: number;
    leaseExpiresAt: Date;
    now: Date;
  }): Promise<ConnectedDeviceCommand[]> {
    const limit = Math.max(1, Math.min(input.limit, 25));
    const leasedRows = await this.knex.transaction(async (trx) => {
      const rows = await trx("connected_device_commands")
        .where({ userId: input.userId, deviceId: input.deviceId, transport: input.transport })
        .whereIn("status", ["pending", "dispatched", "received"])
        .andWhere("expiresAt", ">", input.now)
        .andWhere((builder) => {
          builder
            .where({ status: "pending" })
            .orWhere((nested) => {
              nested.whereIn("status", ["dispatched", "received"]).andWhere("leaseExpiresAt", "<=", input.now);
            });
        })
        .orderBy("createdAt", "asc")
        .limit(limit)
        .forUpdate();

      if (rows.length === 0) {
        return [];
      }

      const ids = rows.map(row => row.id);
      await trx("connected_device_commands")
        .whereIn("id", ids)
        .update({
          status: "dispatched",
          leaseExpiresAt: input.leaseExpiresAt,
          dispatchedAt: input.now,
          deliveredAt: input.now,
          attemptCount: trx.raw("?? + 1", ["attemptCount"]),
          updatedAt: input.now,
        });

      return trx("connected_device_commands")
        .whereIn("id", ids)
        .orderBy("createdAt", "asc");
    });

    return leasedRows.map(row => this.fromEmbeddedCommandRow(row));
  }

  async findEventBySourceId(deviceId: string, sourceEventId: string): Promise<ConnectedDeviceEvent | null> {
    const row = await this.knex("connected_device_events")
      .where({ deviceId, sourceEventId })
      .first();
    return row ? this.fromEventRow(row) : null;
  }

  async attachMediaToEvent(input: {
    deviceId: string;
    sourceEventId: string;
    mediaId: string;
    contentType: string;
    size: number;
  }): Promise<ConnectedDeviceEvent | null> {
    return this.knex.transaction(async trx => {
      let query = trx("connected_device_events")
        .where({ deviceId: input.deviceId, sourceEventId: input.sourceEventId })
        .first();
      if (trx.client.config.client !== "sqlite3" && trx.client.config.client !== "better-sqlite3") query = query.forUpdate();
      const row = await query;
      if (!row) return null;
      const event = this.fromEventRow(row);
      const existingPayload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
        ? event.payload as Record<string, unknown>
        : {};
      const payload = {
        ...existingPayload,
        mediaId: input.mediaId,
        mimeType: input.contentType,
        fileSize: input.size,
        uploaded: true,
      };
      await trx("connected_device_events").where({ id: event.id }).update({ payload: this.stringifyJson(payload) });
      await this.mediaReferenceRecorder.replaceReferences(trx, "connected_device_event", event.id, payload);
      return { ...event, payload };
    });
  }

  async leaseCommandsForTransport(input: {
    transport: ConnectedDeviceTransport;
    limit: number;
    leaseExpiresAt: Date;
    now: Date;
  }): Promise<ConnectedDeviceCommand[]> {
    const limit = Math.max(1, Math.min(input.limit, 100));
    const leasedRows = await this.knex.transaction(async trx => {
      const rows = await trx("connected_device_commands")
        .where({ transport: input.transport })
        .whereIn("status", ["pending", "dispatched", "received"])
        .andWhere("expiresAt", ">", input.now)
        .andWhere(builder => {
          builder.where({ status: "pending" }).orWhere(nested => {
            nested.whereIn("status", ["dispatched", "received"]).andWhere("leaseExpiresAt", "<=", input.now);
          });
        })
        .orderBy("createdAt", "asc")
        .limit(limit)
        .forUpdate();
      if (rows.length === 0) return [];

      const ids = rows.map(row => row.id);
      await trx("connected_device_commands")
        .whereIn("id", ids)
        .update({
          status: "dispatched",
          leaseExpiresAt: input.leaseExpiresAt,
          dispatchedAt: input.now,
          deliveredAt: input.now,
          attemptCount: trx.raw("?? + 1", ["attemptCount"]),
          updatedAt: input.now,
        });
      return trx("connected_device_commands").whereIn("id", ids).orderBy("createdAt", "asc");
    });
    return leasedRows.map(row => this.fromEmbeddedCommandRow(row));
  }

  async markCommandReceived(input: {
    commandId: string;
    userId: string;
    deviceId: string;
    receivedAt: Date;
  }): Promise<ConnectedDeviceCommand | null> {
    await this.knex("connected_device_commands")
      .where({ id: input.commandId, userId: input.userId, deviceId: input.deviceId })
      .whereIn("status", ["pending", "dispatched", "received"])
      .update({ status: "received", receivedAt: input.receivedAt, updatedAt: input.receivedAt });
    return this.findCommandById(input.commandId);
  }

  async cancelCommand(input: {
    commandId: string;
    userId: string;
    deviceId: string;
    canceledAt: Date;
  }): Promise<ConnectedDeviceCommand | null> {
    await this.knex.transaction(async trx => {
      const command = await trx("connected_device_commands")
        .where({ id: input.commandId, userId: input.userId, deviceId: input.deviceId })
        .forUpdate()
        .first();
      if (!command || ["succeeded", "failed", "expired", "canceled", "outcome_unknown"].includes(command.status)) return;
      const outcomeCertainty = command.status === "pending" ? "known" : "outcome_unknown";
      await trx("connected_device_commands")
        .where({ id: input.commandId })
        .update({
          status: "canceled",
          outcomeCertainty,
          cancellationRequestedAt: input.canceledAt,
          cancellationLeaseExpiresAt: null,
          leaseExpiresAt: null,
          completedAt: input.canceledAt,
          lastError: outcomeCertainty === "known"
            ? "Command canceled before execution."
            : "Command cancellation requested after dispatch; outcome is unknown.",
          updatedAt: input.canceledAt,
        });
      await trx("connected_device_artifact_transfers")
        .where({
          userId: input.userId,
          deviceId: input.deviceId,
          parentType: "command",
          parentId: input.commandId,
        })
        .whereIn("status", ["receiving", "committing"])
        .update({
          status: "canceled",
          lastError: "artifact_parent_canceled",
          completedAt: input.canceledAt,
          updatedAt: input.canceledAt,
        });
    });
    return this.findCommandById(input.commandId);
  }

  async leaseCommandCancellationsForTransport(input: {
    transport: ConnectedDeviceTransport;
    limit: number;
    now: Date;
    leaseExpiresAt: Date;
  }): Promise<ConnectedDeviceCommand[]> {
    const limit = Math.max(1, Math.min(input.limit, 100));
    const rows = await this.knex.transaction(async trx => {
      const candidates = await trx("connected_device_commands")
        .where({ transport: input.transport, status: "canceled" })
        .whereNotNull("cancellationRequestedAt")
        .whereNull("cancellationAcknowledgedAt")
        .andWhere("expiresAt", ">", input.now)
        .andWhere((builder) => {
          builder.whereNull("cancellationLeaseExpiresAt").orWhere("cancellationLeaseExpiresAt", "<=", input.now);
        })
        .orderBy("cancellationRequestedAt", "asc")
        .limit(limit)
        .forUpdate();
      if (candidates.length === 0) return [];
      const ids = candidates.map(row => row.id);
      await trx("connected_device_commands")
        .whereIn("id", ids)
        .update({ cancellationLeaseExpiresAt: input.leaseExpiresAt, cancellationDispatchedAt: null, updatedAt: input.now });
      return trx("connected_device_commands").whereIn("id", ids).orderBy("cancellationRequestedAt", "asc");
    });
    return rows.map(row => this.fromEmbeddedCommandRow(row));
  }

  async markCommandCancellationDispatched(input: { commandId: string; dispatchedAt: Date }): Promise<boolean> {
    const updated = await this.knex("connected_device_commands")
      .where({ id: input.commandId, status: "canceled" })
      .whereNull("cancellationDispatchedAt")
      .update({
        cancellationDispatchedAt: input.dispatchedAt,
        cancellationLeaseExpiresAt: this.knex.raw(
          'CASE WHEN "cancellationAcknowledgedAt" IS NULL THEN ? ELSE NULL END',
          [new Date(input.dispatchedAt.getTime() + 15_000)],
        ),
        cancellationAttemptCount: this.knex.raw('"cancellationAttemptCount" + 1'),
        updatedAt: input.dispatchedAt,
      });
    return updated > 0;
  }

  async acknowledgeCommandCancellation(input: {
    commandId: string;
    userId: string;
    deviceId: string;
    commandHash: string;
    status: "applied" | "already_terminal" | "not_active";
    acknowledgedAt: Date;
  }): Promise<ConnectedDeviceCommand | null> {
    await this.knex("connected_device_commands")
      .where({
        id: input.commandId,
        userId: input.userId,
        deviceId: input.deviceId,
        commandHash: input.commandHash,
        status: "canceled",
      })
      .whereNull("cancellationAcknowledgedAt")
      .update({
        cancellationAcknowledgedAt: input.acknowledgedAt,
        cancellationAcknowledgmentStatus: input.status,
        cancellationLeaseExpiresAt: null,
        updatedAt: input.acknowledgedAt,
      });
    return this.findCommandById(input.commandId);
  }

  async completeCommand(input: {
    commandId: string;
    userId: string;
    deviceId: string;
    status: "succeeded" | "failed" | "outcome_unknown";
    resultPayload?: unknown;
    lastError?: string;
    completedAt: Date;
  }): Promise<ConnectedDeviceCommand | null> {
    await this.knex("connected_device_commands")
      .where({ id: input.commandId, userId: input.userId, deviceId: input.deviceId })
      .whereIn("status", ["pending", "dispatched", "received"])
      .update(this.removeUndefined({
        status: input.status,
        outcomeCertainty: input.status === "outcome_unknown" ? "outcome_unknown" : "known",
        resultPayload: this.stringifyJson(input.resultPayload),
        lastError: input.lastError ?? null,
        leaseExpiresAt: null,
        completedAt: input.completedAt,
        updatedAt: input.completedAt,
      }));

    return this.findCommandById(input.commandId);
  }

  async expireCommands(now: Date): Promise<number> {
    return this.knex("connected_device_commands")
      .whereIn("status", ["pending", "dispatched", "received"])
      .andWhere("expiresAt", "<=", now)
      .update({
        status: "expired",
        leaseExpiresAt: null,
        completedAt: now,
        lastError: "Command expired before completion.",
        updatedAt: now,
      });
  }

  async createEventWatcher(watcher: ConnectedDeviceEventWatcher): Promise<ConnectedDeviceEventWatcher> {
    await this.knex("connected_device_event_watchers").insert(this.toEventWatcherRow(watcher));
    return watcher;
  }

  async updateEventWatcher(userId: string, watcherId: string, changes: Partial<ConnectedDeviceEventWatcher>): Promise<ConnectedDeviceEventWatcher | null> {
    await this.knex("connected_device_event_watchers")
      .where({ id: watcherId, userId })
      .update(this.toEventWatcherRow(changes));
    return this.findEventWatcherById(userId, watcherId);
  }

  async deleteEventWatcher(userId: string, watcherId: string): Promise<boolean> {
    const deleted = await this.knex("connected_device_event_watchers")
      .where({ id: watcherId, userId })
      .delete();
    return deleted > 0;
  }

  async listEventWatcherExecutions(userId: string, watcherId: string, checkId?: string): Promise<ConnectedDeviceEventWatcherExecution[]> {
    const query = this.knex("connected_device_event_watcher_executions").where({ userId, watcherId });
    if (checkId !== undefined) query.andWhere("id", checkId);

    const rows = await query.orderBy("createdAt", "desc").orderBy("id", "desc").limit(100);

    return rows.map(row => this.fromEventWatcherExecutionRow(row));
  }

  async findEventWatcherById(userId: string, watcherId: string): Promise<ConnectedDeviceEventWatcher | null> {
    const row = await this.knex("connected_device_event_watchers")
      .where({ id: watcherId, userId })
      .first();
    return row ? this.fromEventWatcherRow(row) : null;
  }

  async listEventWatchers(userId: string, options: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceEventWatcher[]> {
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(options.limit!, 100)) : 50;
    const offset = Number.isFinite(options.offset) ? Math.max(0, options.offset!) : 0;
    const query = this.knex("connected_device_event_watchers")
      .where({ userId })
      .orderBy("createdAt", "desc")
      .limit(limit)
      .offset(offset);

    if (options.deviceId) query.andWhere({ deviceId: options.deviceId });
    if (options.eventType) query.andWhere({ eventType: options.eventType });
    if (options.enabled !== undefined) query.andWhere({ enabled: options.enabled });

    const rows = await query;
    return rows.map(row => this.fromEventWatcherRow(row));
  }

  async listEventWatchersForEvent(userId: string, eventType: string, deviceId: string): Promise<ConnectedDeviceEventWatcher[]> {
    const rows = await this.knex("connected_device_event_watchers")
      .where({ userId, eventType, enabled: true })
      .andWhere((builder) => {
        builder.whereNull("deviceId").orWhere({ deviceId });
      })
      .orderBy("createdAt", "asc");
    return rows.map(row => this.fromEventWatcherRow(row));
  }

  async createEventWatcherExecution(execution: ConnectedDeviceEventWatcherExecution): Promise<ConnectedDeviceEventWatcherExecution> {
    await this.knex("connected_device_event_watcher_executions").insert(this.toEventWatcherExecutionRow(execution));
    return execution;
  }

  async createOrGetEventWatcherExecution(
    execution: ConnectedDeviceEventWatcherExecution,
  ): Promise<ConnectedDeviceEventWatcherExecution> {
    const inserted = await this.knex(
      "connected_device_event_watcher_executions",
    )
      .insert(this.toEventWatcherExecutionRow(execution))
      .onConflict(["watcherId", "eventId"])
      .ignore()
      .returning("*");
    if (inserted[0]) return this.fromEventWatcherExecutionRow(inserted[0]);
    const existing = await this.knex(
      "connected_device_event_watcher_executions",
    )
      .where({ watcherId: execution.watcherId, eventId: execution.eventId })
      .first();
    if (!existing) {
      throw new Error("Device watcher execution conflict could not be recovered");
    }
    return this.fromEventWatcherExecutionRow(existing);
  }

  async reserveEventWatcherExecution(input: {
    watcher: ConnectedDeviceEventWatcher;
    execution: ConnectedDeviceEventWatcherExecution;
    admittedAt: Date;
  }): Promise<{
    claimed: boolean;
    execution?: ConnectedDeviceEventWatcherExecution;
    reason?: "duplicate" | "cooldown" | "failure_backoff" | "hourly_limit" | "disabled";
  }> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const result = await this.knex.transaction(async trx => {
          let watcherQuery = trx("connected_device_event_watchers")
            .where({ id: input.watcher.id, userId: input.watcher.userId });
          if (this.knex.client.config.client === "pg") watcherQuery = watcherQuery.forUpdate();
          const row = await watcherQuery.first();
          if (!row?.enabled) return { claimed: false, reason: "disabled" as const };

          const duplicate = await trx("connected_device_event_watcher_executions")
            .where({ watcherId: input.watcher.id, eventId: input.execution.eventId })
            .first();
          if (duplicate) {
            return {
              claimed: false,
              reason: "duplicate" as const,
              execution: this.fromEventWatcherExecutionRow(duplicate),
            };
          }

          const lastAdmittedAt = row.lastAdmittedAt ? new Date(row.lastAdmittedAt) : undefined;
          const lastTriggeredAt = row.lastTriggeredAt ? new Date(row.lastTriggeredAt) : undefined;
          const cooldownAnchor = lastAdmittedAt && (!lastTriggeredAt || lastAdmittedAt > lastTriggeredAt)
            ? lastAdmittedAt
            : lastTriggeredAt;
          if (cooldownAnchor && input.admittedAt.getTime() - cooldownAnchor.getTime() < Number(row.cooldownSeconds) * 1000) {
            return { claimed: false, reason: "cooldown" as const };
          }
          if (row.lastErrorAt && input.admittedAt.getTime() - new Date(row.lastErrorAt).getTime() < Number(row.failureBackoffSeconds) * 1000) {
            return { claimed: false, reason: "failure_backoff" as const };
          }

          const since = new Date(input.admittedAt.getTime() - 60 * 60 * 1000);
          const countRow = await trx("connected_device_event_watcher_executions")
            .where({ userId: input.watcher.userId, watcherId: input.watcher.id })
            .andWhere("createdAt", ">=", since)
            .count<{ count: string | number }[]>({ count: "id" })
            .first();
          if (Number(countRow?.count ?? 0) >= Number(row.hourlyAttemptLimit)) {
            return { claimed: false, reason: "hourly_limit" as const };
          }

          const admissionVersion = Number(row.admissionVersion ?? 0);
          const reserved = await trx("connected_device_event_watchers")
            .where({ id: input.watcher.id, userId: input.watcher.userId, admissionVersion })
            .update({
              admissionVersion: admissionVersion + 1,
              lastAdmittedAt: input.admittedAt,
              lastAttemptedAt: input.admittedAt,
              updatedAt: input.admittedAt,
            });
          if (reserved === 0) return null;

          await trx("connected_device_event_watcher_executions")
            .insert(this.toEventWatcherExecutionRow(input.execution));
          return { claimed: true, execution: input.execution };
        });
        if (result) return result;
      } catch (error) {
        if (!this.isSqliteBusy(error) || attempt === 3) throw error;
      }
    }
    throw new Error("Connected-device watcher admission authority changed concurrently");
  }

  async updateEventWatcherExecution(executionId: string, changes: Partial<ConnectedDeviceEventWatcherExecution>): Promise<ConnectedDeviceEventWatcherExecution | null> {
    await this.knex("connected_device_event_watcher_executions")
      .where({ id: executionId })
      .update(this.toEventWatcherExecutionRow(changes));
    const row = await this.knex("connected_device_event_watcher_executions")
      .where({ id: executionId })
      .first();
    return row ? this.fromEventWatcherExecutionRow(row) : null;
  }

  async createEventWatcherEffectExecutions(executions: ConnectedDeviceEventWatcherEffectExecution[]): Promise<ConnectedDeviceEventWatcherEffectExecution[]> {
    if (executions.length === 0) {
      return [];
    }
    await this.knex("connected_device_event_watcher_effect_executions")
      .insert(executions.map(execution => this.toEventWatcherEffectExecutionRow(execution)));
    return executions;
  }

  async claimEventWatcherEffectExecution(
    execution: ConnectedDeviceEventWatcherEffectExecution,
  ): Promise<{
    execution: ConnectedDeviceEventWatcherEffectExecution;
    claimed: boolean;
  }> {
    const inserted = await this.knex(
      "connected_device_event_watcher_effect_executions",
    )
      .insert(this.toEventWatcherEffectExecutionRow(execution))
      .onConflict(["watcherId", "eventId", "effectId"])
      .ignore()
      .returning("*");
    if (inserted[0]) {
      return {
        execution: this.fromEventWatcherEffectExecutionRow(inserted[0]),
        claimed: true,
      };
    }
    const existing = await this.knex(
      "connected_device_event_watcher_effect_executions",
    )
      .where({
        watcherId: execution.watcherId,
        eventId: execution.eventId,
        effectId: execution.effectId,
      })
      .first();
    if (!existing) {
      throw new Error("Device watcher effect conflict could not be recovered");
    }
    return {
      execution: this.fromEventWatcherEffectExecutionRow(existing),
      claimed: false,
    };
  }

  async updateEventWatcherEffectExecution(
    executionId: string,
    changes: Partial<ConnectedDeviceEventWatcherEffectExecution>,
  ): Promise<ConnectedDeviceEventWatcherEffectExecution | null> {
    await this.knex("connected_device_event_watcher_effect_executions")
      .where({ id: executionId })
      .update(this.toEventWatcherEffectExecutionRow(changes));
    const row = await this.knex(
      "connected_device_event_watcher_effect_executions",
    )
      .where({ id: executionId })
      .first();
    return row ? this.fromEventWatcherEffectExecutionRow(row) : null;
  }

  async countEventWatcherAttemptsSince(userId: string, watcherId: string, since: Date): Promise<number> {
    const row = await this.knex("connected_device_event_watcher_executions")
      .where({ userId, watcherId })
      .andWhere("createdAt", ">=", since)
      .count<{ count: string | number }>({ count: "*" })
      .first();
    return Number(row?.count ?? 0);
  }

  async recordEventWatcherSuccess(userId: string, watcherId: string, changes: {
    lastAttemptedAt: Date;
    lastTriggeredAt: Date;
    lastMatchedEventId: string;
    targetConversationId?: string | null;
    updatedAt: Date;
  }): Promise<ConnectedDeviceEventWatcher | null> {
    await this.knex("connected_device_event_watchers")
      .where({ id: watcherId, userId })
      .update(this.removeUndefined({
        lastAttemptedAt: changes.lastAttemptedAt,
        lastTriggeredAt: changes.lastTriggeredAt,
        lastErrorAt: null,
        lastMatchedEventId: changes.lastMatchedEventId,
        lastError: null,
        targetConversationId: changes.targetConversationId,
        attemptCount: this.knex.raw("?? + 1", ["attemptCount"]),
        triggerCount: this.knex.raw("?? + 1", ["triggerCount"]),
        updatedAt: changes.updatedAt,
      }));
    return this.findEventWatcherById(userId, watcherId);
  }

  async recordEventWatcherError(userId: string, watcherId: string, changes: {
    lastAttemptedAt: Date;
    lastErrorAt: Date;
    lastError: string;
    updatedAt: Date;
  }): Promise<ConnectedDeviceEventWatcher | null> {
    await this.knex("connected_device_event_watchers")
      .where({ id: watcherId, userId })
      .update({
        lastAttemptedAt: changes.lastAttemptedAt,
        lastErrorAt: changes.lastErrorAt,
        lastError: changes.lastError,
        attemptCount: this.knex.raw("?? + 1", ["attemptCount"]),
        updatedAt: changes.updatedAt,
      });
    return this.findEventWatcherById(userId, watcherId);
  }

  async disableEventWatchersForDevice(userId: string, deviceId: string, error: string): Promise<number> {
    return this.knex("connected_device_event_watchers")
      .where({ userId, deviceId })
      .update({
        enabled: false,
        lastError: error,
        updatedAt: new Date(),
      });
  }

  private applyHistoryTimeRange(query: Knex.QueryBuilder, column: string, range: { from?: Date; to?: Date }): void {
    if (range.from) query.andWhere(column, ">=", range.from);
    if (range.to) query.andWhere(column, "<", range.to);
  }

  private applyHistoryAttentionFilter(query: Knex.QueryBuilder, column: string, group?: "attention"): void {
    if (group === "attention") {
      query.whereIn(column, ["error", "failed", "timeout", "expired", "blocked", "canceled"]);
    }
  }

  private createEventListQuery(options: { limit?: number; offset?: number; eventType?: string; severity?: string; hasMedia?: boolean; from?: Date; to?: Date } = {}) {
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(options.limit!, 100)) : 50;
    const offset = Number.isFinite(options.offset) ? Math.max(0, options.offset!) : 0;
    const query = this.knex("connected_device_events")
      .orderBy("occurredAt", "desc")
      .orderBy("receivedAt", "desc")
      .orderBy("id", "desc")
      .limit(limit)
      .offset(offset);

    this.applyHistoryTimeRange(query, "occurredAt", options);

    if (options.eventType) {
      query.andWhere({ eventType: options.eventType });
    }
    if (options.severity) {
      query.andWhere({ severity: options.severity });
    }
    if (options.hasMedia !== undefined) {
      const matchesMedia = eventHasMedia(this.knex);
      if (options.hasMedia) {
        query.andWhere(matchesMedia);
      } else {
        query.andWhereNot(matchesMedia);
      }
    }

    return query;
  }

  private countRowsToMap(rows: Array<{ deviceId: string; count: string | number }>): Map<string, number> {
    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.deviceId, Number(row.count ?? 0));
    }
    return counts;
  }

  private async disconnectConnectionWithAuthority(input: {
    sessionId: string;
    ownerGeneration: number;
    disconnectedAt: Date;
    staleBefore?: Date;
  }): Promise<boolean> {
    return await this.knex.transaction(async trx => {
      const candidate = await trx("connected_device_connections")
        .where({ sessionId: input.sessionId, ownerGeneration: input.ownerGeneration })
        .first();
      if (!candidate) return false;

      if (candidate.deviceId) {
        await this.lockDevice(trx, candidate.userId, candidate.deviceId);
      }
      const query = trx("connected_device_connections")
        .where({
          sessionId: input.sessionId,
          ownerGeneration: input.ownerGeneration,
        })
        .whereNot({ status: "revoked" });
      if (input.staleBefore) {
        query.where({ status: "connected" }).andWhere(builder => {
          builder
            .where("lastHeartbeatAt", "<", input.staleBefore!)
            .orWhere(nested => nested
              .whereNull("lastHeartbeatAt")
              .andWhere("updatedAt", "<", input.staleBefore!));
        });
      }

      const changed = await query.update({
        status: "disconnected",
        disconnectedAt: input.disconnectedAt,
        updatedAt: input.disconnectedAt,
      });
      if (changed === 0) return false;

      if (!candidate.deviceId) return true;

      const active = await trx("connected_device_connections")
        .where({ userId: candidate.userId, deviceId: candidate.deviceId })
        .whereIn("status", ONLINE_CONNECTION_STATUSES)
        .first("id");
      if (!active) {
        const lastActivityAt = candidate.lastHeartbeatAt ?? candidate.updatedAt;
        await trx("connected_devices")
          .where({ id: candidate.deviceId, userId: candidate.userId })
          .whereNot({ status: "revoked" })
          .update({
            status: "offline",
            lastSeenAt: lastActivityAt,
            updatedAt: input.disconnectedAt,
          });
      }
      return true;
    });
  }

  private async expirePendingConnectionsAndReconcilePresence(now: Date): Promise<void> {
    await this.knex.transaction(async trx => {
      await trx("connected_device_connections")
        .where({ status: "pending" })
        .whereNotNull("expiresAt")
        .andWhere("expiresAt", "<=", now)
        .update({
          status: "expired",
          updatedAt: now,
        });

      await trx("connected_devices as device")
        .where("device.status", "online")
        .whereNotExists(function findLiveConnection() {
          this.select(1)
            .from("connected_device_connections as connection")
            .whereRaw('connection."deviceId" = device.id')
            .whereIn("connection.status", ONLINE_CONNECTION_STATUSES);
        })
        .update({
          status: "offline",
          updatedAt: now,
        });
    });
  }

  private restoreLegacyOfflineActionAvailability(
    device: ConnectedDevice,
    connection: ConnectedDeviceConnection,
    restoredAt: Date,
  ): ConnectedDevice["actionAvailability"] {
    const hasLegacyOfflineOverlay = device.actionAvailability?.some(
      entry => entry.reason === "parent device offline",
    );
    if (!hasLegacyOfflineOverlay) return undefined;
    if (connection.actionAvailability?.length) return connection.actionAvailability;

    const actionNames = connection.supportedActions?.length
      ? connection.supportedActions
      : device.supportedActions;
    if (!actionNames?.length) return undefined;
    const updatedAt = restoredAt.toISOString();
    return [...new Set(actionNames)]
      .sort((left, right) => left.localeCompare(right))
      .map(action => ({ action, status: "available" as const, updatedAt }));
  }

  private async lockDevice(
    trx: Knex.Transaction,
    userId: string,
    deviceId: string,
  ): Promise<void> {
    if (this.knex.client.config.client === "pg") {
      await trx("connected_devices").where({ id: deviceId, userId }).forUpdate().first("id");
      return;
    }
    await trx("connected_devices")
      .where({ id: deviceId, userId })
      .update({ updatedAt: trx.ref("updatedAt") });
  }

  private isSqliteBusy(error: unknown): boolean {
    const candidate = error as { code?: string; errno?: number };
    return candidate.code === "SQLITE_BUSY" || candidate.errno === 5;
  }

  private toDeviceRow(device: Partial<ConnectedDevice>): Record<string, unknown> {
    return this.removeUndefined({
      ...device,
      defaultAllowedRoots: this.stringifyJson(device.defaultAllowedRoots),
      defaultPermissions: this.stringifyJson(device.defaultPermissions),
      supportedActions: this.stringifyJson(device.supportedActions),
      actionDescriptors: this.stringifyJson(device.actionDescriptors),
      actionAvailability: this.stringifyJson(device.actionAvailability),
      supportedEvents: this.stringifyJson(device.supportedEvents),
      eventDescriptors: this.stringifyJson(device.eventDescriptors),
      realtimeMediaSources: this.stringifyJson(device.realtimeMediaSources),
      components: this.stringifyJson(device.components),
    });
  }

  private fromDeviceRow(row: any): ConnectedDevice {
    const {eventSequence: _sourceCursor, ...device} = row;
    return {
      ...device,
      trusted: Boolean(row.trusted),
      defaultAllowedRoots: this.parseJson(row.defaultAllowedRoots, []),
      defaultPermissions: this.parseJson(row.defaultPermissions, { read: true, write: true, shell: true, gui: true }),
      supportedActions: this.parseJson(row.supportedActions, undefined),
      actionDescriptors: this.parseJson(row.actionDescriptors, undefined),
      actionAvailability: this.parseJson(row.actionAvailability, undefined),
      supportedEvents: this.parseJson(row.supportedEvents, undefined),
      eventDescriptors: this.parseJson(row.eventDescriptors, undefined),
      realtimeMediaSources: this.parseJson(row.realtimeMediaSources, undefined),
      components: this.parseJson(row.components, undefined),
      capabilitySnapshotVersion: Number(row.capabilitySnapshotVersion ?? 0),
      ownerGeneration: Number(row.ownerGeneration ?? 0),
      capabilitySnapshotCorrelationId: row.capabilitySnapshotCorrelationId ?? undefined,
      capabilitySnapshotAcceptedAt: row.capabilitySnapshotAcceptedAt ? new Date(row.capabilitySnapshotAcceptedAt) : undefined,
      capabilitySnapshotConnectionId: row.capabilitySnapshotConnectionId ?? undefined,
      firstSeenAt: new Date(row.firstSeenAt),
      lastSeenAt: row.lastSeenAt ? new Date(row.lastSeenAt) : undefined,
      revokedAt: row.revokedAt ? new Date(row.revokedAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toConnectionRow(connection: Partial<ConnectedDeviceConnection>): Record<string, unknown> {
    return this.removeUndefined({
      ...connection,
      allowedRoots: this.stringifyJson(connection.allowedRoots),
      permissions: this.stringifyJson(connection.permissions),
      metadata: this.stringifyJson(connection.metadata),
      supportedActions: this.stringifyJson(connection.supportedActions),
      actionDescriptors: this.stringifyJson(connection.actionDescriptors),
      actionAvailability: this.stringifyJson(connection.actionAvailability),
      supportedEvents: this.stringifyJson(connection.supportedEvents),
      eventDescriptors: this.stringifyJson(connection.eventDescriptors),
      realtimeMediaSources: this.stringifyJson(connection.realtimeMediaSources),
    });
  }

  private fromConnectionRow(row: any): ConnectedDeviceConnection {
    return {
      ...row,
      allowedRoots: this.parseJson(row.allowedRoots, []),
      permissions: this.parseJson(row.permissions, { read: true, write: true, shell: true, gui: true }),
      metadata: this.parseJson(row.metadata, undefined),
      supportedActions: this.parseJson(row.supportedActions, undefined),
      actionDescriptors: this.parseJson(row.actionDescriptors, undefined),
      actionAvailability: this.parseJson(row.actionAvailability, undefined),
      supportedEvents: this.parseJson(row.supportedEvents, undefined),
      eventDescriptors: this.parseJson(row.eventDescriptors, undefined),
      realtimeMediaSources: this.parseJson(row.realtimeMediaSources, undefined),
      capabilitySnapshotVersion: Number(row.capabilitySnapshotVersion ?? 0),
      capabilitySnapshotCorrelationId: row.capabilitySnapshotCorrelationId ?? undefined,
      capabilitySnapshotAcceptedAt: row.capabilitySnapshotAcceptedAt ? new Date(row.capabilitySnapshotAcceptedAt) : undefined,
      connectedAt: row.connectedAt ? new Date(row.connectedAt) : undefined,
      disconnectedAt: row.disconnectedAt ? new Date(row.disconnectedAt) : undefined,
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : undefined,
      lastHeartbeatAt: row.lastHeartbeatAt ? new Date(row.lastHeartbeatAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toAuditRow(audit: Partial<ConnectedDeviceActionAudit>): Record<string, unknown> {
    return this.removeUndefined(audit);
  }

  private fromAuditRow(row: any): ConnectedDeviceActionAudit {
    return {
      ...row,
      requestedAt: new Date(row.requestedAt),
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined,
    };
  }

  private toEventRow(event: Partial<ConnectedDeviceEvent>): Record<string, unknown> {
    return this.removeUndefined({
      ...event,
      payload: this.stringifyJson(event.payload),
    });
  }

  private fromEventRow(row: any): ConnectedDeviceEvent {
    const {sourceSequence: _sourceCursor, ...event} = row;
    return {
      ...event,
      payload: this.parseJson(row.payload, undefined),
      occurredAt: new Date(row.occurredAt),
      receivedAt: new Date(row.receivedAt),
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : undefined,
    };
  }

  private fromAuditHistoryRow(row: any): ConnectedDeviceCommandHistoryItem {
    return this.removeUndefined({
      id: `audit:${row.id}`,
      kind: "action_audit",
      deviceId: row.deviceId ?? undefined,
      deviceLabel: row.deviceLabel ?? row.deviceName ?? undefined,
      action: row.action,
      status: row.status,
      runtimeKind: row.runtimeKind ?? undefined,
      transport: row.transport ?? undefined,
      createdAt: new Date(row.requestedAt),
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined,
      attemptCount: 1,
      errorSummary: this.summarizeText(row.error),
      actionAuditId: row.id ?? undefined,
    }) as unknown as ConnectedDeviceCommandHistoryItem;
  }

  private fromDeviceCommandHistoryRow(row: any): ConnectedDeviceCommandHistoryItem {
    return this.removeUndefined({
      id: `embedded:${row.id}`,
      kind: "device_command",
      deviceId: row.deviceId ?? undefined,
      deviceLabel: row.deviceLabel ?? row.deviceName ?? undefined,
      action: row.action,
      status: row.status,
      runtimeKind: row.runtimeKind ?? undefined,
      transport: row.transport ?? undefined,
      outcomeCertainty: row.outcomeCertainty ?? undefined,
      createdAt: new Date(row.createdAt),
      deliveredAt: row.deliveredAt ? new Date(row.deliveredAt) : undefined,
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined,
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : undefined,
      attemptCount: Number(row.attemptCount ?? 0),
      errorSummary: this.summarizeText(row.lastError),
      resultSummary: this.summarizeJson(this.parseJson(row.resultPayload, undefined)),
      actionAuditId: row.actionAuditId ?? undefined,
      commandId: row.id ?? undefined,
    }) as unknown as ConnectedDeviceCommandHistoryItem;
  }

  private toEmbeddedCommandRow(command: Partial<ConnectedDeviceCommand>): Record<string, unknown> {
    return this.removeUndefined({
      ...command,
      payload: this.stringifyJson(command.payload),
      resultPayload: this.stringifyJson(command.resultPayload),
    });
  }

  private fromEmbeddedCommandRow(row: any): ConnectedDeviceCommand {
    return {
      ...row,
      payload: this.parseJson(row.payload, undefined),
      resultPayload: this.parseJson(row.resultPayload, undefined),
      leaseExpiresAt: row.leaseExpiresAt ? new Date(row.leaseExpiresAt) : undefined,
      expiresAt: new Date(row.expiresAt),
      attemptCount: Number(row.attemptCount ?? 0),
      dispatchedAt: row.dispatchedAt ? new Date(row.dispatchedAt) : undefined,
      receivedAt: row.receivedAt ? new Date(row.receivedAt) : undefined,
      deliveredAt: row.deliveredAt ? new Date(row.deliveredAt) : undefined,
      cancellationRequestedAt: row.cancellationRequestedAt ? new Date(row.cancellationRequestedAt) : undefined,
      cancellationLeaseExpiresAt: row.cancellationLeaseExpiresAt ? new Date(row.cancellationLeaseExpiresAt) : undefined,
      cancellationDispatchedAt: row.cancellationDispatchedAt ? new Date(row.cancellationDispatchedAt) : undefined,
      cancellationAcknowledgedAt: row.cancellationAcknowledgedAt ? new Date(row.cancellationAcknowledgedAt) : undefined,
      cancellationAcknowledgmentStatus: row.cancellationAcknowledgmentStatus ?? undefined,
      cancellationAttemptCount: Number(row.cancellationAttemptCount ?? 0),
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toEventWatcherRow(watcher: Partial<ConnectedDeviceEventWatcher>): Record<string, unknown> {
    const rule = watcher.rule;
    const state = { ...watcher };
    delete state.rule;
    return this.removeUndefined({
      ...state,
      managementScope: watcher.managementScope ? this.stringifyJson(watcher.managementScope) : undefined,
      enabled: watcher.enabled,
      deviceId: rule?.deviceId,
      eventType: rule?.eventType,
      condition: rule ? this.stringifyJson(rule.condition) : undefined,
      cooldownSeconds: rule?.cooldownSeconds,
      failureBackoffSeconds: rule?.failureBackoffSeconds,
      hourlyAttemptLimit: rule?.hourlyAttemptLimit,
      effects: rule ? this.stringifyJson(rule.effects) : undefined,
      originConversationId: rule?.originConversationId,
    });
  }

  private fromEventWatcherRow(row: any): ConnectedDeviceEventWatcher {
    return {
      ...(row.managementScope ? { managementScope: this.parseJson(row.managementScope, undefined) } : {}),
      id: row.id,
      userId: row.userId,
      name: row.name,
      enabled: Boolean(row.enabled),
      rule: {
        deviceId: row.deviceId ?? null,
        eventType: row.eventType,
        condition: this.parseJson(row.condition, undefined),
        cooldownSeconds: Number(row.cooldownSeconds ?? 300),
        failureBackoffSeconds: Number(row.failureBackoffSeconds ?? 60),
        hourlyAttemptLimit: Number(row.hourlyAttemptLimit ?? 12),
        effects: this.parseJson(row.effects, []),
        originConversationId: row.originConversationId ?? null,
      },
      targetConversationId: row.targetConversationId ?? null,
      lastAttemptedAt: row.lastAttemptedAt ? new Date(row.lastAttemptedAt) : undefined,
      triggerCount: Number(row.triggerCount ?? 0),
      lastTriggeredAt: row.lastTriggeredAt ? new Date(row.lastTriggeredAt) : undefined,
      lastAdmittedAt: row.lastAdmittedAt ? new Date(row.lastAdmittedAt) : undefined,
      admissionVersion: Number(row.admissionVersion ?? 0),
      lastErrorAt: row.lastErrorAt ? new Date(row.lastErrorAt) : undefined,
      lastMatchedEventId: row.lastMatchedEventId ?? null,
      attemptCount: Number(row.attemptCount ?? 0),
      lastError: row.lastError ?? null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toEventWatcherExecutionRow(execution: Partial<ConnectedDeviceEventWatcherExecution>): Record<string, unknown> {
    return this.removeUndefined(execution);
  }

  private fromEventWatcherExecutionRow(row: any): ConnectedDeviceEventWatcherExecution {
    return {
      ...row,
      createdAt: new Date(row.createdAt),
    };
  }

  private toEventWatcherEffectExecutionRow(execution: Partial<ConnectedDeviceEventWatcherEffectExecution>): Record<string, unknown> {
    return this.removeUndefined(execution);
  }

  private fromEventWatcherEffectExecutionRow(
    row: any,
  ): ConnectedDeviceEventWatcherEffectExecution {
    return {
      ...row,
      startedAt: new Date(row.startedAt),
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined,
    };
  }

  private async claimEventEvaluationRows(
    trx: Knex.Transaction,
    eventIds: string[],
    input: {
      ownerId: string;
      now: Date;
      leaseDurationMs: number;
    },
  ): Promise<ConnectedDeviceEventEvaluationClaim> {
    const leaseToken = `${input.ownerId}:${randomUUID()}`;
    if (eventIds.length === 0) return { leaseToken, items: [] };
    await trx("connected_device_event_evaluations")
      .whereIn("eventId", eventIds)
      .whereIn("status", ["pending", "processing"])
      .andWhere(builder => {
        builder
          .whereNull("nextAttemptAt")
          .orWhere("nextAttemptAt", "<=", input.now);
      })
      .andWhere(builder => {
        builder
          .whereNull("leaseExpiresAt")
          .orWhere("leaseExpiresAt", "<=", input.now);
      })
      .update({
        status: "processing",
        leaseToken,
        leaseExpiresAt: new Date(
          input.now.getTime() + input.leaseDurationMs,
        ),
        attempts: trx.raw("?? + 1", ["attempts"]),
        updatedAt: input.now,
      });
    const rows = await trx("connected_device_events as events")
      .join(
        "connected_device_event_evaluations as evaluations",
        "evaluations.eventId",
        "events.id",
      )
      .where("evaluations.leaseToken", leaseToken)
      .select("events.*", "evaluations.attempts as evaluationAttempts")
      .orderBy("evaluations.createdAt", "asc");
    return {
      leaseToken,
      items: rows.map(row => ({
        event: this.fromEventRow(row),
        attempts: Number(row.evaluationAttempts ?? 1),
      })),
    };
  }

  private toCredentialRow(credential: Partial<ConnectedDeviceCredential>): Record<string, unknown> {
    return this.removeUndefined({
      ...credential,
      scopes: this.stringifyJson(credential.scopes),
    });
  }

  private fromCredentialRow(row: any): ConnectedDeviceCredential {
    return {
      ...row,
      activationStatus: row.activationStatus ?? "active",
      scopes: this.parseJson(row.scopes, []),
      lastUsedAt: row.lastUsedAt ? new Date(row.lastUsedAt) : undefined,
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : undefined,
      activatedAt: row.activatedAt ? new Date(row.activatedAt) : undefined,
      brokerRevokedAt: row.brokerRevokedAt ? new Date(row.brokerRevokedAt) : undefined,
      brokerCertificateExpiresAt: row.brokerCertificateExpiresAt ? new Date(row.brokerCertificateExpiresAt) : undefined,
      rotatedAt: row.rotatedAt ? new Date(row.rotatedAt) : undefined,
      revokedAt: row.revokedAt ? new Date(row.revokedAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toEnrollmentRow(enrollment: Partial<ConnectedDeviceEnrollment>): Record<string, unknown> {
    return this.removeUndefined(enrollment);
  }

  private fromEnrollmentRow(row: any): ConnectedDeviceEnrollment {
    return {
      ...row,
      redeemAttemptCount: Number(row.redeemAttemptCount ?? 0),
      lastRedeemAttemptAt: row.lastRedeemAttemptAt ? new Date(row.lastRedeemAttemptAt) : undefined,
      lockedAt: row.lockedAt ? new Date(row.lockedAt) : undefined,
      expiresAt: new Date(row.expiresAt),
      consumedAt: row.consumedAt ? new Date(row.consumedAt) : undefined,
      revokedAt: row.revokedAt ? new Date(row.revokedAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private stringifyJson(value: unknown): unknown {
    return value === undefined ? undefined : JSON.stringify(value);
  }

  private parseJson<T>(value: unknown, fallback: T): T {
    if (value === undefined || value === null) {
      return fallback;
    }
    if (typeof value !== "string") {
      return value as T;
    }
    return JSON.parse(value) as T;
  }

  private summarizeJson(value: unknown): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    return this.summarizeText(typeof value === "string" ? value : JSON.stringify(value));
  }

  private summarizeText(value: unknown): string | undefined {
    if (typeof value !== "string") {
      return undefined;
    }

    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }

    return trimmed.length > COMMAND_HISTORY_SUMMARY_LIMIT
      ? `${trimmed.slice(0, COMMAND_HISTORY_SUMMARY_LIMIT - 3)}...`
      : trimmed;
  }

  private removeUndefined(row: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
  }
}
