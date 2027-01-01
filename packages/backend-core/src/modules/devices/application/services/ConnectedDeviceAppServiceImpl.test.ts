import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import {
  ConnectedDevice,
  ConnectedDeviceActionAudit,
  ConnectedDeviceCommandHistoryItem,
  ConnectedDeviceConnection,
  ConnectedDeviceCredential,
  ConnectedDeviceCommand,
  ConnectedDeviceEnrollment,
  ConnectedDeviceEvent,
  ConnectedDeviceEventDeliveryHealth,
  ConnectedDeviceEventWatcher,
  ConnectedDeviceEventWatcherEffectExecution,
  ConnectedDeviceEventWatcherExecution,
  ConnectedDeviceTransport,
} from "../../domain/entities/ConnectedDevice.js";
import { ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { ConnectedDeviceAppServiceImpl } from "./ConnectedDeviceAppServiceImpl.js";
import { ConnectedDeviceEventIngestionService } from "./ConnectedDeviceEventIngestionService.js";
import { ConnectedDeviceEventWatcherService } from "./ConnectedDeviceEventWatcherService.js";
import { ConnectedDeviceEventEvaluationWorkerService } from "./ConnectedDeviceEventEvaluationWorkerService.js";
import { MqttCredentialProvisionerRegistry } from "../ports/services/MqttCredentialProvisioner.js";

chai.use(chaiAsPromised);
const { expect } = chai;

class InMemoryConnectedDeviceRepository implements ConnectedDeviceRepository {
  devices = new Map<string, ConnectedDevice>();
  connections = new Map<string, ConnectedDeviceConnection>();
  credentials = new Map<string, ConnectedDeviceCredential>();
  enrollments = new Map<string, ConnectedDeviceEnrollment>();
  audits = new Map<string, ConnectedDeviceActionAudit>();
  events = new Map<string, ConnectedDeviceEvent>();
  eventEvaluations = new Map<string, {
    status: "pending" | "processing" | "completed";
    attempts: number;
    leaseToken?: string;
    nextAttemptAt?: Date;
  }>();
  watchers = new Map<string, ConnectedDeviceEventWatcher>();
  watcherExecutions = new Map<string, ConnectedDeviceEventWatcherExecution>();
  watcherEffectExecutions = new Map<string, ConnectedDeviceEventWatcherEffectExecution>();
  embeddedCommands = new Map<string, ConnectedDeviceCommand>();
  livenessLease?: { ownerId: string; expiresAt: Date };

  async createDevice(device: ConnectedDevice): Promise<ConnectedDevice> {
    this.devices.set(device.id, device);
    return device;
  }

  async consumeEnrollmentAndCreateDevice(input: {
    enrollmentId: string;
    consumedAt: Date;
    device: ConnectedDevice;
    credential: ConnectedDeviceCredential;
  }): Promise<{ enrollment: ConnectedDeviceEnrollment; device: ConnectedDevice; credential: ConnectedDeviceCredential } | null> {
    const enrollment = this.enrollments.get(input.enrollmentId);
    if (!enrollment || enrollment.status !== "pending" || enrollment.consumedAt || enrollment.lockedAt) return null;
    this.devices.set(input.device.id, input.device);
    this.credentials.set(input.credential.id, input.credential);
    const consumed: ConnectedDeviceEnrollment = {
      ...enrollment,
      status: "consumed",
      consumedAt: input.consumedAt,
      deviceId: input.device.id,
      credentialId: input.credential.id,
      updatedAt: input.consumedAt,
    };
    this.enrollments.set(enrollment.id, consumed);
    return { enrollment: consumed, device: input.device, credential: input.credential };
  }

  async updateDevice(deviceId: string, userId: string, changes: Partial<ConnectedDevice>): Promise<ConnectedDevice | null> {
    const device = this.devices.get(deviceId);
    if (!device || device.userId !== userId) return null;
    const updated = { ...device, ...changes } as ConnectedDevice;
    this.devices.set(deviceId, updated);
    return updated;
  }

  async deleteDevice(deviceId: string, userId: string): Promise<boolean> {
    const device = this.devices.get(deviceId);
    if (!device || device.userId !== userId) return false;
    this.devices.delete(deviceId);
    for (const [credentialId, credential] of this.credentials) {
      if (credential.deviceId === deviceId) {
        this.credentials.delete(credentialId);
      }
    }
    for (const [eventId, event] of this.events) {
      if (event.deviceId === deviceId) {
        this.events.delete(eventId);
      }
    }
    for (const [watcherId, watcher] of this.watchers) {
      if (watcher.rule.deviceId === deviceId) {
        this.watchers.delete(watcherId);
      }
    }
    for (const [executionId, execution] of this.watcherExecutions) {
      if (execution.deviceId === deviceId) {
        this.watcherExecutions.delete(executionId);
      }
    }
    for (const [sessionId, connection] of this.connections) {
      if (connection.deviceId === deviceId) {
        this.connections.set(sessionId, { ...connection, deviceId: undefined });
      }
    }
    for (const [enrollmentId, enrollment] of this.enrollments) {
      if (enrollment.deviceId === deviceId) {
        this.enrollments.set(enrollmentId, { ...enrollment, deviceId: undefined });
      }
    }
    for (const [auditId, audit] of this.audits) {
      if (audit.deviceId === deviceId) {
        this.audits.set(auditId, { ...audit, deviceId: undefined });
      }
    }
    return true;
  }

  async findDeviceById(userId: string, deviceId: string): Promise<ConnectedDevice | null> {
    const device = this.devices.get(deviceId);
    return device?.userId === userId ? device : null;
  }

  async findDeviceByGlobalId(deviceId: string): Promise<ConnectedDevice | null> {
    return this.devices.get(deviceId) ?? null;
  }

  async listDevices(userId: string): Promise<ConnectedDevice[]> {
    return [...this.devices.values()].filter(device => device.userId === userId);
  }

  async createConnection(connection: ConnectedDeviceConnection): Promise<ConnectedDeviceConnection> {
    this.connections.set(connection.sessionId, connection);
    return connection;
  }

  async activateLocalAgentConnection(connection: ConnectedDeviceConnection): Promise<ConnectedDeviceConnection | null> {
    const current = this.connections.get(connection.sessionId);
    if ((current?.ownerGeneration ?? -1) > (connection.ownerGeneration ?? 0)) return null;
    this.connections.set(connection.sessionId, connection);
    if (connection.deviceId) {
      const device = this.devices.get(connection.deviceId);
      if (device && device.status !== "revoked") {
        this.devices.set(device.id, { ...device, status: "online", lastSeenAt: connection.lastHeartbeatAt, updatedAt: connection.updatedAt });
      }
    }
    return connection;
  }

  async touchLocalAgentConnection(sessionId: string, ownerGeneration: number, heartbeatAt: Date, eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth): Promise<boolean> {
    const connection = this.connections.get(sessionId);
    if (!connection || (connection.ownerGeneration ?? 0) !== ownerGeneration || connection.status === "revoked") return false;
    this.connections.set(sessionId, {
      ...connection,
      status: "connected",
      lastHeartbeatAt: heartbeatAt,
      disconnectedAt: undefined,
      metadata: eventDeliveryHealth
        ? { ...connection.metadata, eventDeliveryHealth }
        : connection.metadata,
      updatedAt: heartbeatAt,
    });
    if (connection.deviceId) {
      const device = this.devices.get(connection.deviceId);
      if (device && device.status !== "revoked") this.devices.set(device.id, { ...device, status: "online", lastSeenAt: heartbeatAt, updatedAt: heartbeatAt });
    }
    return true;
  }

  async disconnectLocalAgentConnection(sessionId: string, ownerGeneration: number, disconnectedAt: Date): Promise<boolean> {
    const connection = this.connections.get(sessionId);
    if (!connection || (connection.ownerGeneration ?? 0) !== ownerGeneration || connection.status === "revoked") return false;
    this.connections.set(sessionId, { ...connection, status: "disconnected", disconnectedAt, updatedAt: disconnectedAt });
    if (connection.deviceId && !this.hasLiveConnection(connection.userId, connection.deviceId)) {
      const device = this.devices.get(connection.deviceId);
      if (device && device.status !== "revoked") {
        this.devices.set(device.id, this.markDeviceOffline(device, connection.lastHeartbeatAt ?? connection.updatedAt, disconnectedAt));
      }
    }
    return true;
  }

  async deleteConnectionBySessionId(sessionId: string): Promise<void> {
    this.connections.delete(sessionId);
  }

  async updateConnectionBySessionId(sessionId: string, changes: Partial<ConnectedDeviceConnection>): Promise<ConnectedDeviceConnection | null> {
    const connection = this.connections.get(sessionId);
    if (!connection) return null;
    const updated = { ...connection, ...changes } as ConnectedDeviceConnection;
    this.connections.set(sessionId, updated);
    return updated;
  }

  async findConnectionBySessionId(sessionId: string): Promise<ConnectedDeviceConnection | null> {
    return this.connections.get(sessionId) ?? null;
  }

  async listConnectionsForUser(userId: string): Promise<ConnectedDeviceConnection[]> {
    return [...this.connections.values()]
      .filter(connection => connection.userId === userId)
      .sort((left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime()
        || left.sessionId.localeCompare(right.sessionId),
      );
  }

  async listStaleConnectedConnections(cutoff: Date): Promise<ConnectedDeviceConnection[]> {
    return [...this.connections.values()].filter(connection => {
      const lastActivity = connection.lastHeartbeatAt ?? connection.updatedAt;
      return connection.status === "connected"
        && lastActivity < cutoff;
    });
  }

  async markStaleConnectedConnectionsDisconnected(
    cutoff: Date,
    disconnectedAt: Date,
  ): Promise<ConnectedDeviceConnection[]> {
    const staleConnections = await this.listStaleConnectedConnections(cutoff);
    for (const connection of staleConnections) {
      this.connections.set(connection.sessionId, {
        ...connection,
        status: "disconnected",
        disconnectedAt,
        updatedAt: disconnectedAt,
      });
      if (connection.deviceId && !this.hasLiveConnection(connection.userId, connection.deviceId)) {
        const device = this.devices.get(connection.deviceId);
        if (device && device.status !== "revoked") {
          this.devices.set(device.id, this.markDeviceOffline(device, connection.lastHeartbeatAt ?? connection.updatedAt, disconnectedAt));
        }
      }
    }
    for (const connection of this.connections.values()) {
      if (connection.status === "pending" && connection.expiresAt && connection.expiresAt <= disconnectedAt) {
        this.connections.set(connection.sessionId, {
          ...connection,
          status: "expired",
          updatedAt: disconnectedAt,
        });
      }
    }
    for (const device of this.devices.values()) {
      if (device.status === "online" && !this.hasLiveConnection(device.userId, device.id)) {
        this.devices.set(device.id, { ...device, status: "offline", updatedAt: disconnectedAt });
      }
    }
    return staleConnections;
  }

  private hasLiveConnection(userId: string, deviceId: string): boolean {
    return [...this.connections.values()].some(connection =>
      connection.userId === userId
      && connection.deviceId === deviceId
      && ["connecting", "connected"].includes(connection.status)
    );
  }

  private markDeviceOffline(device: ConnectedDevice, lastSeenAt: Date, updatedAt: Date): ConnectedDevice {
    return {
      ...device,
      status: "offline",
      lastSeenAt,
      updatedAt,
    };
  }

  async tryAcquireLivenessSweepLease(input: {
    ownerId: string;
    now: Date;
    expiresAt: Date;
  }): Promise<boolean> {
    if (this.livenessLease && this.livenessLease.expiresAt > input.now) {
      return false;
    }
    this.livenessLease = {
      ownerId: input.ownerId,
      expiresAt: input.expiresAt,
    };
    return true;
  }

  async releaseLivenessSweepLease(ownerId: string): Promise<void> {
    if (this.livenessLease?.ownerId === ownerId) {
      this.livenessLease = undefined;
    }
  }

  async listConnections(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]> {
    return [...this.connections.values()]
      .filter(connection => connection.userId === userId && connection.deviceId === deviceId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async listConnectedConnectionsForUser(userId: string): Promise<ConnectedDeviceConnection[]> {
    return [...this.connections.values()]
      .filter(connection => connection.userId === userId && connection.status === "connected")
      .sort((a, b) =>
        b.updatedAt.getTime() - a.updatedAt.getTime()
        || a.sessionId.localeCompare(b.sessionId),
      );
  }

  async listLatestConnectionsForDevices(userId: string, deviceIds: string[]): Promise<Map<string, ConnectedDeviceConnection>> {
    const latestConnections = new Map<string, ConnectedDeviceConnection>();
    const deviceIdSet = new Set(deviceIds);
    const connections = [...this.connections.values()]
      .filter(connection => connection.userId === userId && connection.deviceId && deviceIdSet.has(connection.deviceId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    for (const connection of connections) {
      if (connection.deviceId && !latestConnections.has(connection.deviceId)) {
        latestConnections.set(connection.deviceId, connection);
      }
    }

    return latestConnections;
  }

  async listActiveConnectionsForDevice(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]> {
    const now = new Date();
    return [...this.connections.values()].filter(connection =>
      connection.userId === userId
      && connection.deviceId === deviceId
      && ["pending", "connecting", "connected"].includes(connection.status)
      && (connection.status !== "pending" || !connection.expiresAt || connection.expiresAt > now)
    );
  }

  async createAudit(audit: ConnectedDeviceActionAudit): Promise<ConnectedDeviceActionAudit> {
    this.audits.set(audit.id, audit);
    return audit;
  }

  async updateAudit(auditId: string, changes: Partial<ConnectedDeviceActionAudit>): Promise<ConnectedDeviceActionAudit | null> {
    const audit = this.audits.get(auditId);
    if (!audit) return null;
    const updated = { ...audit, ...changes } as ConnectedDeviceActionAudit;
    this.audits.set(auditId, updated);
    return updated;
  }

  async listAudit(userId: string, deviceId: string): Promise<ConnectedDeviceActionAudit[]> {
    return [...this.audits.values()].filter(audit => audit.userId === userId && audit.deviceId === deviceId);
  }

  async listCommandHistory(userId: string, options: { deviceId?: string; status?: string; action?: string; runtimeKind?: string; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceCommandHistoryItem[]> {
    const auditItems: ConnectedDeviceCommandHistoryItem[] = [...this.audits.values()]
      .filter(audit => audit.userId === userId)
      .filter(audit => !options.deviceId || audit.deviceId === options.deviceId)
      .filter(audit => !options.status || audit.status === options.status)
      .filter(audit => !options.action || audit.action === options.action)
      .filter(audit => !options.runtimeKind || audit.runtimeKind === options.runtimeKind)
      .map(audit => ({
        id: `audit:${audit.id}`,
        kind: "action_audit",
        deviceId: audit.deviceId,
        action: audit.action,
        status: audit.status,
        runtimeKind: audit.runtimeKind,
        createdAt: audit.requestedAt,
        completedAt: audit.completedAt,
        attemptCount: 1,
        errorSummary: audit.error,
        actionAuditId: audit.id,
      }));
    const commandItems: ConnectedDeviceCommandHistoryItem[] = [...this.embeddedCommands.values()]
      .filter(command => command.userId === userId)
      .filter(command => !options.deviceId || command.deviceId === options.deviceId)
      .filter(command => !options.status || command.status === options.status)
      .filter(command => !options.action || command.action === options.action)
      .map(command => ({
        id: `embedded:${command.id}`,
        kind: "device_command",
        deviceId: command.deviceId,
        action: command.action,
        status: command.status,
        runtimeKind: "embedded_http",
        createdAt: command.createdAt,
        deliveredAt: command.deliveredAt,
        completedAt: command.completedAt,
        expiresAt: command.expiresAt,
        attemptCount: command.attemptCount,
        errorSummary: command.lastError ?? undefined,
        resultSummary: command.resultPayload === undefined ? undefined : JSON.stringify(command.resultPayload),
        actionAuditId: command.actionAuditId,
        commandId: command.id,
      }));

    return [...auditItems, ...commandItems]
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .slice(options.offset ?? 0, (options.offset ?? 0) + (options.limit ?? 50));
  }

  async createEvent(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEvent> {
    this.events.set(event.id, event);
    return event;
  }

  async createEventWithEvaluation(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEvent> {
    await this.createEvent(event);
    this.eventEvaluations.set(event.id, { status: "pending", attempts: 0 });
    return event;
  }

  async ingestEventWithEvaluation(event: ConnectedDeviceEvent) {
    if (event.sourceEventId) {
      const existing = [...this.events.values()].find(candidate =>
        candidate.deviceId === event.deviceId && candidate.sourceEventId === event.sourceEventId
      );
      if (existing) {
        return {
          status: existing.sourceEventHash === event.sourceEventHash ? "duplicate" as const : "conflict" as const,
          event: existing,
        };
      }
    }
    return { status: "accepted" as const, event: await this.createEventWithEvaluation(event) };
  }

  async findEventById(eventId: string): Promise<ConnectedDeviceEvent | null> {
    return this.events.get(eventId) ?? null;
  }

  async findEventBySourceId(deviceId: string, sourceEventId: string): Promise<ConnectedDeviceEvent | null> {
    return [...this.events.values()].find(event => event.deviceId === deviceId && event.sourceEventId === sourceEventId) ?? null;
  }

  async attachMediaToEvent(input: { deviceId: string; sourceEventId: string; mediaId: string; contentType: string; size: number }): Promise<ConnectedDeviceEvent | null> {
    const event = await this.findEventBySourceId(input.deviceId, input.sourceEventId);
    if (!event) return null;
    const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? event.payload as Record<string, unknown>
      : {};
    const updated = { ...event, payload: { ...payload, mediaId: input.mediaId, mimeType: input.contentType, fileSize: input.size, uploaded: true } };
    this.events.set(event.id, updated);
    return updated;
  }

  async claimEventEvaluations(input: {
    ownerId: string;
    limit: number;
    now: Date;
    leaseDurationMs: number;
  }) {
    const eventIds = [...this.eventEvaluations.entries()]
      .filter(([, state]) =>
        state.status === "pending"
        && (!state.nextAttemptAt || state.nextAttemptAt <= input.now)
      )
      .slice(0, input.limit)
      .map(([eventId]) => eventId);
    return this.claimEvaluations(eventIds, input.ownerId);
  }

  async claimEventEvaluationById(input: {
    eventId: string;
    ownerId: string;
    now: Date;
    leaseDurationMs: number;
  }) {
    const state = this.eventEvaluations.get(input.eventId);
    const eventIds = state?.status === "pending"
      && (!state.nextAttemptAt || state.nextAttemptAt <= input.now)
      ? [input.eventId]
      : [];
    return this.claimEvaluations(eventIds, input.ownerId);
  }

  async completeEventEvaluations(
    eventIds: string[],
    leaseToken: string,
    _completedAt: Date,
  ): Promise<number> {
    let completed = 0;
    for (const eventId of eventIds) {
      const state = this.eventEvaluations.get(eventId);
      if (state?.leaseToken === leaseToken) {
        this.eventEvaluations.set(eventId, {
          status: "completed",
          attempts: state.attempts,
        });
        completed += 1;
      }
    }
    return completed;
  }

  async renewEventEvaluationLease(
    eventIds: string[],
    leaseToken: string,
    _leaseExpiresAt: Date,
  ): Promise<number> {
    return eventIds.filter(eventId =>
      this.eventEvaluations.get(eventId)?.leaseToken === leaseToken
    ).length;
  }

  async deferEventEvaluation(input: {
    eventId: string;
    leaseToken: string;
    nextAttemptAt: Date;
    sanitizedError: string;
  }): Promise<number> {
    const state = this.eventEvaluations.get(input.eventId);
    if (state?.leaseToken === input.leaseToken) {
      this.eventEvaluations.set(input.eventId, {
        status: "pending",
        attempts: state.attempts,
        nextAttemptAt: input.nextAttemptAt,
      });
      return 1;
    }
    return 0;
  }

  private claimEvaluations(eventIds: string[], ownerId: string) {
    const leaseToken = `${ownerId}:lease`;
    const items = eventIds.flatMap(eventId => {
      const event = this.events.get(eventId);
      const state = this.eventEvaluations.get(eventId);
      if (!event || !state) return [];
      const attempts = state.attempts + 1;
      this.eventEvaluations.set(eventId, {
        status: "processing",
        attempts,
        leaseToken,
      });
      return [{ event, attempts }];
    });
    return { leaseToken, items };
  }

  async listEvents(userId: string, deviceId: string, options: { limit?: number; offset?: number; eventType?: string } = {}): Promise<ConnectedDeviceEvent[]> {
    return [...this.events.values()]
      .filter(event => event.userId === userId && event.deviceId === deviceId && (!options.eventType || event.eventType === options.eventType))
      .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())
      .slice(options.offset ?? 0, (options.offset ?? 0) + (options.limit ?? 50));
  }

  async listUserEvents(userId: string, options: { limit?: number; offset?: number; eventType?: string } = {}): Promise<ConnectedDeviceEvent[]> {
    return [...this.events.values()]
      .filter(event => event.userId === userId && (!options.eventType || event.eventType === options.eventType))
      .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())
      .slice(options.offset ?? 0, (options.offset ?? 0) + (options.limit ?? 50));
  }

  async createCredential(credential: ConnectedDeviceCredential): Promise<ConnectedDeviceCredential> {
    this.credentials.set(credential.id, credential);
    return credential;
  }

  async updateCredential(credentialId: string, changes: Partial<ConnectedDeviceCredential>): Promise<ConnectedDeviceCredential | null> {
    const credential = this.credentials.get(credentialId);
    if (!credential) return null;
    const updated = { ...credential, ...changes } as ConnectedDeviceCredential;
    this.credentials.set(credentialId, updated);
    return updated;
  }

  async findCredentialByPrefix(keyPrefix: string): Promise<ConnectedDeviceCredential | null> {
    return [...this.credentials.values()].find(credential => credential.keyPrefix === keyPrefix) ?? null;
  }

  async listActiveCredentialsForDevice(userId: string, deviceId: string): Promise<ConnectedDeviceCredential[]> {
    const now = new Date();
    return [...this.credentials.values()]
      .filter(credential =>
        credential.userId === userId
        && credential.deviceId === deviceId
        && !credential.revokedAt
        && (!credential.expiresAt || credential.expiresAt > now)
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async listMqttCredentialsNeedingBrokerRevocation(now: Date, limit: number): Promise<ConnectedDeviceCredential[]> {
    return [...this.credentials.values()]
      .filter(credential => credential.transport === "mqtt" && credential.brokerCredentialId && !credential.brokerRevokedAt)
      .filter(credential => Boolean(credential.revokedAt)
        || credential.activationStatus === "pending" && Boolean(credential.expiresAt && credential.expiresAt <= now))
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .slice(0, limit);
  }

  async activateCredentialAndRevokeOthers(input: {
    credentialId: string;
    userId: string;
    deviceId: string;
    activatedAt: Date;
  }): Promise<{ credential: ConnectedDeviceCredential; revoked: ConnectedDeviceCredential[] } | null> {
    const credential = this.credentials.get(input.credentialId);
    if (!credential || credential.userId !== input.userId || credential.deviceId !== input.deviceId
      || credential.activationStatus !== "pending" || credential.revokedAt
      || (credential.expiresAt && credential.expiresAt <= input.activatedAt)) return null;
    const revoked: ConnectedDeviceCredential[] = [];
    for (const current of this.credentials.values()) {
      if (current.id === credential.id || current.userId !== input.userId || current.deviceId !== input.deviceId || current.revokedAt) continue;
      const updated = { ...current, revokedAt: input.activatedAt, rotatedAt: input.activatedAt, updatedAt: input.activatedAt };
      this.credentials.set(current.id, updated);
      revoked.push(updated);
    }
    const activated = { ...credential, activationStatus: "active" as const, activatedAt: input.activatedAt, expiresAt: null, updatedAt: input.activatedAt };
    this.credentials.set(credential.id, activated);
    return { credential: activated, revoked };
  }

  async revokeActiveCredentialsForDevice(userId: string, deviceId: string, revokedAt: Date, exceptCredentialId?: string): Promise<number> {
    let count = 0;
    for (const credential of this.credentials.values()) {
      if (
        credential.userId === userId
        && credential.deviceId === deviceId
        && !credential.revokedAt
        && credential.id !== exceptCredentialId
      ) {
        this.credentials.set(credential.id, {
          ...credential,
          revokedAt,
          rotatedAt: revokedAt,
          updatedAt: revokedAt,
        });
        count += 1;
      }
    }
    return count;
  }

  async createEnrollment(enrollment: ConnectedDeviceEnrollment): Promise<ConnectedDeviceEnrollment> {
    this.enrollments.set(enrollment.id, enrollment);
    return enrollment;
  }

  async updateEnrollment(enrollmentId: string, changes: Partial<ConnectedDeviceEnrollment>): Promise<ConnectedDeviceEnrollment | null> {
    const enrollment = this.enrollments.get(enrollmentId);
    if (!enrollment) return null;
    const updated = { ...enrollment, ...changes } as ConnectedDeviceEnrollment;
    this.enrollments.set(enrollmentId, updated);
    return updated;
  }

  async findEnrollmentById(userId: string, enrollmentId: string): Promise<ConnectedDeviceEnrollment | null> {
    const enrollment = this.enrollments.get(enrollmentId);
    return enrollment?.userId === userId ? enrollment : null;
  }

  async findEnrollmentByLookupHash(userCodeLookupHash: string): Promise<ConnectedDeviceEnrollment | null> {
    return [...this.enrollments.values()].find(enrollment => enrollment.userCodeLookupHash === userCodeLookupHash) ?? null;
  }

  async listEnrollments(userId: string, options: { limit?: number; offset?: number; status?: string } = {}): Promise<ConnectedDeviceEnrollment[]> {
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
    return [...this.enrollments.values()]
      .filter(enrollment => enrollment.userId === userId && (!options.status || enrollment.status === options.status))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(offset, offset + limit);
  }

  async claimPendingEnrollment(enrollmentId: string, changes: Partial<ConnectedDeviceEnrollment>): Promise<ConnectedDeviceEnrollment | null> {
    const enrollment = this.enrollments.get(enrollmentId);
    if (!enrollment) return null;
    if (enrollment.status !== "pending" || enrollment.lockedAt || enrollment.consumedAt) {
      return null;
    }

    const updated = { ...enrollment, ...changes } as ConnectedDeviceEnrollment;
    this.enrollments.set(enrollmentId, updated);
    return updated;
  }

  async touchCredentialLastUsedAt(credentialId: string, lastUsedAt: Date): Promise<boolean> {
    const credential = this.credentials.get(credentialId);
    if (!credential || credential.revokedAt || credential.lastUsedAt && credential.lastUsedAt >= lastUsedAt) return false;
    this.credentials.set(credentialId, { ...credential, lastUsedAt, updatedAt: lastUsedAt });
    return true;
  }

  async recordEnrollmentRedeemAttempt(input: { enrollmentId: string; attemptedAt: Date; maximumAttempts: number; status?: ConnectedDeviceEnrollment["status"] }): Promise<ConnectedDeviceEnrollment | null> {
    const enrollment = this.enrollments.get(input.enrollmentId);
    if (!enrollment || enrollment.status !== "pending" || enrollment.lockedAt || enrollment.consumedAt) return null;
    const redeemAttemptCount = (enrollment.redeemAttemptCount ?? 0) + 1;
    const updated: ConnectedDeviceEnrollment = {
      ...enrollment,
      ...(input.status ? { status: input.status } : {}),
      redeemAttemptCount,
      lastRedeemAttemptAt: input.attemptedAt,
      lockedAt: redeemAttemptCount >= input.maximumAttempts ? input.attemptedAt : enrollment.lockedAt,
      updatedAt: input.attemptedAt,
    };
    this.enrollments.set(input.enrollmentId, updated);
    return updated;
  }

  async listLatestEventsForDevices(userId: string, deviceIds: string[], options: { severities?: string[] } = {}): Promise<Map<string, ConnectedDeviceEvent>> {
    const latest = new Map<string, ConnectedDeviceEvent>();
    const deviceIdSet = new Set(deviceIds);
    const severitySet = new Set(options.severities ?? []);
    const events = [...this.events.values()]
      .filter(event =>
        event.userId === userId
        && deviceIdSet.has(event.deviceId)
        && (severitySet.size === 0 || severitySet.has(event.severity))
      )
      .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());

    for (const event of events) {
      if (!latest.has(event.deviceId)) {
        latest.set(event.deviceId, event);
      }
    }

    return latest;
  }

  async countActiveConnectionsForDevices(userId: string, deviceIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const deviceIdSet = new Set(deviceIds);
    for (const connection of this.connections.values()) {
      if (
        connection.userId === userId
        && connection.deviceId
        && deviceIdSet.has(connection.deviceId)
        && ["connecting", "connected"].includes(connection.status)
      ) {
        counts.set(connection.deviceId, (counts.get(connection.deviceId) ?? 0) + 1);
      }
    }
    return counts;
  }

  async countConnectionsSinceForDevices(userId: string, deviceIds: string[], since: Date): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const deviceIdSet = new Set(deviceIds);
    for (const connection of this.connections.values()) {
      if (
        connection.userId === userId
        && connection.deviceId
        && deviceIdSet.has(connection.deviceId)
        && connection.connectedAt
        && connection.connectedAt >= since
      ) {
        counts.set(connection.deviceId, (counts.get(connection.deviceId) ?? 0) + 1);
      }
    }
    return counts;
  }

  async pruneEvents(options: { olderThan?: Date; maxEventsPerDevice?: number; batchSize?: number; maxBatches?: number }): Promise<{ deletedOldEvents: number; deletedOverflowEvents: number }> {
    const batchSize = Math.max(1, Math.min(options.batchSize ?? 1_000, 10_000));
    const maxBatches = Math.max(1, Math.min(options.maxBatches ?? 10, 100));
    let deletedOldEvents = 0;
    let deletedOverflowEvents = 0;

    if (options.olderThan) {
      const oldIds = [...this.events.values()]
        .filter(event => event.receivedAt < options.olderThan!)
        .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime())
        .slice(0, batchSize * maxBatches)
        .map(event => event.id);
      for (const eventId of oldIds) {
        if (this.events.delete(eventId)) {
          deletedOldEvents += 1;
        }
      }
    }

    if (options.maxEventsPerDevice && options.maxEventsPerDevice > 0) {
      const byDevice = new Map<string, ConnectedDeviceEvent[]>();
      for (const event of this.events.values()) {
        byDevice.set(event.deviceId, [...(byDevice.get(event.deviceId) ?? []), event]);
      }

      let batches = 0;
      for (const deviceEvents of byDevice.values()) {
        if (batches >= maxBatches) break;
        const overflow = deviceEvents
          .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())
          .slice(options.maxEventsPerDevice, options.maxEventsPerDevice + batchSize);
        for (const event of overflow) {
          if (this.events.delete(event.id)) {
            deletedOverflowEvents += 1;
          }
        }
        if (overflow.length > 0) {
          batches += 1;
        }
      }
    }

    return { deletedOldEvents, deletedOverflowEvents };
  }

  async createCommand(command: ConnectedDeviceCommand): Promise<ConnectedDeviceCommand> {
    this.embeddedCommands.set(command.id, command);
    return command;
  }

  async findCommandById(commandId: string): Promise<ConnectedDeviceCommand | null> {
    return this.embeddedCommands.get(commandId) ?? null;
  }

  async leaseCommandsForDevice(input: { userId: string; deviceId: string; transport: ConnectedDeviceTransport; limit: number; leaseExpiresAt: Date; now: Date }): Promise<ConnectedDeviceCommand[]> {
    const commands = [...this.embeddedCommands.values()]
      .filter(command =>
        command.userId === input.userId
        && command.deviceId === input.deviceId
        && command.transport === input.transport
        && command.expiresAt > input.now
        && (
          command.status === "pending"
          || command.status === "dispatched" && Boolean(command.leaseExpiresAt && command.leaseExpiresAt <= input.now)
        )
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, input.limit);

    for (const command of commands) {
      this.embeddedCommands.set(command.id, {
        ...command,
        status: "dispatched",
        dispatchedAt: input.now,
        leaseExpiresAt: input.leaseExpiresAt,
        deliveredAt: input.now,
        attemptCount: command.attemptCount + 1,
        updatedAt: input.now,
      });
    }

    return commands.map(command => this.embeddedCommands.get(command.id)!);
  }

  async leaseCommandsForTransport(input: { transport: ConnectedDeviceTransport; limit: number; leaseExpiresAt: Date; now: Date }): Promise<ConnectedDeviceCommand[]> {
    const commands = [...this.embeddedCommands.values()]
      .filter(command =>
        command.transport === input.transport
        && command.expiresAt > input.now
        && (
          command.status === "pending"
          || command.status === "dispatched" && Boolean(command.leaseExpiresAt && command.leaseExpiresAt <= input.now)
        )
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, input.limit);

    for (const command of commands) {
      this.embeddedCommands.set(command.id, {
        ...command,
        status: "dispatched",
        dispatchedAt: input.now,
        leaseExpiresAt: input.leaseExpiresAt,
        deliveredAt: input.now,
        attemptCount: command.attemptCount + 1,
        updatedAt: input.now,
      });
    }

    return commands.map(command => this.embeddedCommands.get(command.id)!);
  }

  async markCommandReceived(input: { commandId: string; userId: string; deviceId: string; receivedAt: Date }): Promise<ConnectedDeviceCommand | null> {
    const command = this.embeddedCommands.get(input.commandId);
    if (!command || command.userId !== input.userId || command.deviceId !== input.deviceId) return null;
    if (command.status !== "pending" && command.status !== "dispatched") return command;
    const updated: ConnectedDeviceCommand = {
      ...command,
      status: "received",
      receivedAt: input.receivedAt,
      leaseExpiresAt: null,
      updatedAt: input.receivedAt,
    };
    this.embeddedCommands.set(command.id, updated);
    return updated;
  }

  async cancelCommand(input: { commandId: string; userId: string; deviceId: string; canceledAt: Date }): Promise<ConnectedDeviceCommand | null> {
    const command = this.embeddedCommands.get(input.commandId);
    if (!command || command.userId !== input.userId || command.deviceId !== input.deviceId) return null;
    if (["succeeded", "failed", "expired", "canceled", "outcome_unknown"].includes(command.status)) return command;
    const outcomeCertainty = command.status === "pending" ? "known" as const : "outcome_unknown" as const;
    const updated: ConnectedDeviceCommand = {
      ...command,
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
    };
    this.embeddedCommands.set(command.id, updated);
    return updated;
  }

  async leaseCommandCancellationsForTransport(input: { transport: ConnectedDeviceTransport; limit: number; now: Date; leaseExpiresAt: Date }): Promise<ConnectedDeviceCommand[]> {
    const commands = [...this.embeddedCommands.values()]
      .filter(command => command.transport === input.transport
        && command.status === "canceled"
        && command.cancellationRequestedAt
        && !command.cancellationAcknowledgedAt
        && command.expiresAt > input.now
        && (!command.cancellationLeaseExpiresAt || command.cancellationLeaseExpiresAt <= input.now))
      .sort((a, b) => a.cancellationRequestedAt!.getTime() - b.cancellationRequestedAt!.getTime())
      .slice(0, input.limit);
    for (const command of commands) {
      this.embeddedCommands.set(command.id, { ...command, cancellationLeaseExpiresAt: input.leaseExpiresAt, cancellationDispatchedAt: null, updatedAt: input.now });
    }
    return commands.map(command => this.embeddedCommands.get(command.id)!);
  }

  async markCommandCancellationDispatched(input: { commandId: string; dispatchedAt: Date }): Promise<boolean> {
    const command = this.embeddedCommands.get(input.commandId);
    if (!command || command.status !== "canceled" || command.cancellationAcknowledgedAt || command.cancellationDispatchedAt) return false;
    this.embeddedCommands.set(command.id, {
      ...command,
      cancellationDispatchedAt: input.dispatchedAt,
      cancellationLeaseExpiresAt: new Date(input.dispatchedAt.getTime() + 15_000),
      cancellationAttemptCount: (command.cancellationAttemptCount ?? 0) + 1,
      updatedAt: input.dispatchedAt,
    });
    return true;
  }

  async acknowledgeCommandCancellation(input: { commandId: string; userId: string; deviceId: string; commandHash: string; status: "applied" | "already_terminal" | "not_active"; acknowledgedAt: Date }): Promise<ConnectedDeviceCommand | null> {
    const command = this.embeddedCommands.get(input.commandId);
    if (!command || command.userId !== input.userId || command.deviceId !== input.deviceId
      || command.commandHash !== input.commandHash || command.status !== "canceled") return command ?? null;
    const updated: ConnectedDeviceCommand = {
      ...command,
      cancellationAcknowledgedAt: input.acknowledgedAt,
      cancellationAcknowledgmentStatus: input.status,
      cancellationLeaseExpiresAt: null,
      updatedAt: input.acknowledgedAt,
    };
    this.embeddedCommands.set(command.id, updated);
    return updated;
  }

  async completeCommand(input: { commandId: string; userId: string; deviceId: string; status: "succeeded" | "failed" | "outcome_unknown"; resultPayload?: unknown; lastError?: string; completedAt: Date }): Promise<ConnectedDeviceCommand | null> {
    const command = this.embeddedCommands.get(input.commandId);
    if (!command || command.userId !== input.userId || command.deviceId !== input.deviceId) return null;
    if (command.status !== "pending" && command.status !== "dispatched" && command.status !== "received") return command;
    const updated: ConnectedDeviceCommand = {
      ...command,
      status: input.status,
      outcomeCertainty: input.status === "outcome_unknown" ? "outcome_unknown" : "known",
      resultPayload: input.resultPayload,
      lastError: input.lastError,
      leaseExpiresAt: null,
      completedAt: input.completedAt,
      updatedAt: input.completedAt,
    };
    this.embeddedCommands.set(command.id, updated);
    return updated;
  }

  async expireCommands(now: Date): Promise<number> {
    let expired = 0;
    for (const command of this.embeddedCommands.values()) {
      if ((command.status === "pending" || command.status === "dispatched" || command.status === "received") && command.expiresAt <= now) {
        this.embeddedCommands.set(command.id, {
          ...command,
          status: "expired",
          leaseExpiresAt: null,
          completedAt: now,
          lastError: "Command expired before completion.",
          updatedAt: now,
        });
        expired += 1;
      }
    }
    return expired;
  }

  async createEventWatcher(watcher: ConnectedDeviceEventWatcher): Promise<ConnectedDeviceEventWatcher> {
    this.watchers.set(watcher.id, watcher);
    return watcher;
  }

  async updateEventWatcher(userId: string, watcherId: string, changes: Partial<ConnectedDeviceEventWatcher>): Promise<ConnectedDeviceEventWatcher | null> {
    const watcher = this.watchers.get(watcherId);
    if (!watcher || watcher.userId !== userId) return null;
    const updated = { ...watcher, ...changes } as ConnectedDeviceEventWatcher;
    this.watchers.set(watcherId, updated);
    return updated;
  }

  async deleteEventWatcher(userId: string, watcherId: string): Promise<boolean> {
    const watcher = this.watchers.get(watcherId);
    if (!watcher || watcher.userId !== userId) return false;
    this.watchers.delete(watcherId);
    for (const [executionId, execution] of this.watcherExecutions) {
      if (execution.watcherId === watcherId) {
        this.watcherExecutions.delete(executionId);
      }
    }
    return true;
  }

  async findEventWatcherById(userId: string, watcherId: string): Promise<ConnectedDeviceEventWatcher | null> {
    const watcher = this.watchers.get(watcherId);
    return watcher?.userId === userId ? watcher : null;
  }

  async listEventWatchers(userId: string, options: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceEventWatcher[]> {
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
    return [...this.watchers.values()]
      .filter(watcher =>
        watcher.userId === userId
        && (!options.deviceId || watcher.rule.deviceId === options.deviceId)
        && (!options.eventType || watcher.rule.eventType === options.eventType)
        && (options.enabled === undefined || watcher.enabled === options.enabled)
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(offset, offset + limit);
  }

  async listEventWatchersForEvent(userId: string, eventType: string, deviceId: string): Promise<ConnectedDeviceEventWatcher[]> {
    return [...this.watchers.values()].filter(watcher =>
      watcher.userId === userId
      && watcher.enabled
      && watcher.rule.eventType === eventType
      && (!watcher.rule.deviceId || watcher.rule.deviceId === deviceId)
    );
  }

  async createEventWatcherExecution(execution: ConnectedDeviceEventWatcherExecution): Promise<ConnectedDeviceEventWatcherExecution> {
    this.watcherExecutions.set(execution.id, execution);
    return execution;
  }

  async createOrGetEventWatcherExecution(execution: ConnectedDeviceEventWatcherExecution): Promise<ConnectedDeviceEventWatcherExecution> {
    const existing = [...this.watcherExecutions.values()].find(
      candidate =>
        candidate.watcherId === execution.watcherId
        && candidate.eventId === execution.eventId,
    );
    return existing ?? this.createEventWatcherExecution(execution);
  }

  async reserveEventWatcherExecution(input: {
    watcher: ConnectedDeviceEventWatcher;
    execution: ConnectedDeviceEventWatcherExecution;
    admittedAt: Date;
  }): Promise<{ claimed: boolean; execution?: ConnectedDeviceEventWatcherExecution; reason?: "duplicate" | "cooldown" | "failure_backoff" | "hourly_limit" | "disabled" }> {
    const watcher = this.watchers.get(input.watcher.id);
    if (!watcher?.enabled) return { claimed: false, reason: "disabled" };
    const duplicate = [...this.watcherExecutions.values()].find(item => item.watcherId === watcher.id && item.eventId === input.execution.eventId);
    if (duplicate) return { claimed: false, reason: "duplicate", execution: duplicate };
    const cooldownAnchor = watcher.lastAdmittedAt && (!watcher.lastTriggeredAt || watcher.lastAdmittedAt > watcher.lastTriggeredAt)
      ? watcher.lastAdmittedAt
      : watcher.lastTriggeredAt;
    if (cooldownAnchor && input.admittedAt.getTime() - cooldownAnchor.getTime() < watcher.rule.cooldownSeconds * 1000) return { claimed: false, reason: "cooldown" };
    if (watcher.lastErrorAt && input.admittedAt.getTime() - watcher.lastErrorAt.getTime() < watcher.rule.failureBackoffSeconds * 1000) return { claimed: false, reason: "failure_backoff" };
    const since = input.admittedAt.getTime() - 60 * 60 * 1000;
    const attempts = [...this.watcherExecutions.values()].filter(item => item.watcherId === watcher.id && item.createdAt.getTime() >= since).length;
    if (attempts >= watcher.rule.hourlyAttemptLimit) return { claimed: false, reason: "hourly_limit" };
    this.watchers.set(watcher.id, { ...watcher, admissionVersion: (watcher.admissionVersion ?? 0) + 1, lastAdmittedAt: input.admittedAt, lastAttemptedAt: input.admittedAt, updatedAt: input.admittedAt });
    this.watcherExecutions.set(input.execution.id, input.execution);
    return { claimed: true, execution: input.execution };
  }

  async updateEventWatcherExecution(executionId: string, changes: Partial<ConnectedDeviceEventWatcherExecution>): Promise<ConnectedDeviceEventWatcherExecution | null> {
    const execution = this.watcherExecutions.get(executionId);
    if (!execution) return null;
    const updated = { ...execution, ...changes };
    this.watcherExecutions.set(executionId, updated);
    return updated;
  }

  async createEventWatcherEffectExecutions(executions: ConnectedDeviceEventWatcherEffectExecution[]): Promise<ConnectedDeviceEventWatcherEffectExecution[]> {
    for (const execution of executions) {
      this.watcherEffectExecutions.set(execution.id, execution);
    }
    return executions;
  }

  async claimEventWatcherEffectExecution(
    execution: ConnectedDeviceEventWatcherEffectExecution,
  ): Promise<{ execution: ConnectedDeviceEventWatcherEffectExecution; claimed: boolean }> {
    const existing = [...this.watcherEffectExecutions.values()].find(
      candidate =>
        candidate.watcherId === execution.watcherId
        && candidate.eventId === execution.eventId
        && candidate.effectId === execution.effectId,
    );
    if (existing) return { execution: existing, claimed: false };
    this.watcherEffectExecutions.set(execution.id, execution);
    return { execution, claimed: true };
  }

  async updateEventWatcherEffectExecution(
    executionId: string,
    changes: Partial<ConnectedDeviceEventWatcherEffectExecution>,
  ): Promise<ConnectedDeviceEventWatcherEffectExecution | null> {
    const existing = this.watcherEffectExecutions.get(executionId);
    if (!existing) return null;
    const updated = { ...existing, ...changes };
    this.watcherEffectExecutions.set(executionId, updated);
    return updated;
  }

  async listEventWatcherExecutions(userId: string, watcherId: string): Promise<ConnectedDeviceEventWatcherExecution[]> {
    return [...this.watcherExecutions.values()].filter(item => item.userId === userId && item.watcherId === watcherId);
  }

  async countEventWatcherAttemptsSince(userId: string, watcherId: string, since: Date): Promise<number> {
    return [...this.watcherExecutions.values()].filter(execution =>
      execution.userId === userId
      && execution.watcherId === watcherId
      && execution.createdAt >= since
    ).length;
  }

  async recordEventWatcherSuccess(userId: string, watcherId: string, changes: {
    lastAttemptedAt: Date;
    lastTriggeredAt: Date;
    lastMatchedEventId: string;
    targetConversationId?: string | null;
    updatedAt: Date;
  }): Promise<ConnectedDeviceEventWatcher | null> {
    const watcher = this.watchers.get(watcherId);
    if (!watcher || watcher.userId !== userId) return null;
    const updated: ConnectedDeviceEventWatcher = {
      ...watcher,
      lastAttemptedAt: changes.lastAttemptedAt,
      lastTriggeredAt: changes.lastTriggeredAt,
      lastErrorAt: null,
      lastMatchedEventId: changes.lastMatchedEventId,
      lastError: null,
      targetConversationId: changes.targetConversationId ?? watcher.targetConversationId,
      attemptCount: watcher.attemptCount + 1,
      triggerCount: watcher.triggerCount + 1,
      updatedAt: changes.updatedAt,
    };
    this.watchers.set(watcherId, updated);
    return updated;
  }

  async recordEventWatcherError(userId: string, watcherId: string, changes: {
    lastAttemptedAt: Date;
    lastErrorAt: Date;
    lastError: string;
    updatedAt: Date;
  }): Promise<ConnectedDeviceEventWatcher | null> {
    const watcher = this.watchers.get(watcherId);
    if (!watcher || watcher.userId !== userId) return null;
    const updated: ConnectedDeviceEventWatcher = {
      ...watcher,
      lastAttemptedAt: changes.lastAttemptedAt,
      lastErrorAt: changes.lastErrorAt,
      lastError: changes.lastError,
      attemptCount: watcher.attemptCount + 1,
      updatedAt: changes.updatedAt,
    };
    this.watchers.set(watcherId, updated);
    return updated;
  }

  async disableEventWatchersForDevice(userId: string, deviceId: string, reason: string): Promise<number> {
    let count = 0;
    for (const watcher of this.watchers.values()) {
      if (watcher.userId === userId && watcher.rule.deviceId === deviceId && watcher.enabled) {
        this.watchers.set(watcher.id, {
          ...watcher,
          enabled: false,
          lastError: reason,
          updatedAt: new Date(),
        });
        count += 1;
      }
    }
    return count;
  }
}

describe("ConnectedDeviceAppServiceImpl", () => {
  const logger = {
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
    debug: sinon.stub(),
  };

  function createService(mqttProvisioner?: {
    prepareGateway(input: { clientIdPrefix: string; username: string; password: string }): Promise<void>;
    provision(input: { deviceId: string; enrollmentId: string }): Promise<any>;
    revoke(brokerCredentialId: string): Promise<void>;
  }) {
    const repository = new InMemoryConnectedDeviceRepository();
    const configService = {
      getString: sinon.stub().callsFake((key: string) => {
        if (key === "auth.identityLinkTokenHmacKey") {
          return "test-enrollment-hmac-key";
        }
        if (key === "runtime.deploymentMode") return "standalone";
        if (key === "runtime.processRole") return "combined";
        return "";
      }),
      getOptionalNumber: sinon.stub().returns(undefined),
      getOptionalBoolean: sinon.stub().returns(undefined),
      getOptionalString: sinon.stub().returns(undefined),
      getOptionalStringArray: sinon.stub().returns(undefined),
    };
    const mediaAppService = {
      ingestConnectedDeviceMedia: sinon.stub(),
    };
    const eventWatcherService = {
      evaluateEvent: sinon.stub().resolves(),
      disableRulesForDevice: sinon.stub().resolves(),
      createRule: sinon.stub(),
      updateRule: sinon.stub(),
      deleteRule: sinon.stub(),
      listRules: sinon.stub(),
    };
    const eventEvaluationWorker = new ConnectedDeviceEventEvaluationWorkerService(
      repository,
      eventWatcherService as any,
      logger as any,
    );
    const mqttProvisioners = new MqttCredentialProvisionerRegistry();
    if (mqttProvisioner) mqttProvisioners.register(mqttProvisioner);
    const artifactRepository = {
      summarizeActiveTransfers: sinon.stub().resolves(new Map()),
    };
    const watcherIntake = { ingestEvent: sinon.stub().resolves() };
    const service = new ConnectedDeviceAppServiceImpl(
      repository,
      logger as any,
      configService as any,
      mediaAppService as any,
      eventWatcherService as any,
      new ConnectedDeviceEventIngestionService(repository),
      mqttProvisioners,
      artifactRepository as any,
      watcherIntake,
    );
    return {
      watcherIntake,
      repository,
      service,
      configService,
      mediaAppService,
      eventWatcherService,
      eventEvaluationWorker,
    };
  }

  function createWatcherHarness(overrides: { createNotification?: sinon.SinonStub; invokeAction?: sinon.SinonStub } = {}) {
    const repository = new InMemoryConnectedDeviceRepository();
    const createNotification = overrides.createNotification ?? sinon.stub().resolves({ id: "notification-1" });
    const invokeAction = overrides.invokeAction ?? sinon.stub().resolves({ ok: true });
    const watcherService = new ConnectedDeviceEventWatcherService(
      repository,
      { createNotification } as any,
      {
        getConversationById: sinon.stub().resolves(null),
        createConversation: sinon.stub().resolves({ id: "conversation-1", userId: "user-1" }),
      } as any,
      { save: sinon.stub().callsFake(async message => message) } as any,
      { recordMessageActivity: sinon.stub().resolves() } as any,
      { getMediaContent: sinon.stub().resolves({ type: "image", mediaId: "11111111-1111-4111-8111-111111111111" }) } as any,
      { createRunFromDeviceRule: sinon.stub().resolves({ runId: "run-1" }) } as any,
      { getDefaultConversationModel: sinon.stub().returns("gpt-test") } as any,
      { invoke: invokeAction } as any,
      logger as any,
    );
    return { repository, watcherService, createNotification, invokeAction };
  }

  function createDevice(id = "device-1"): ConnectedDevice {
    const now = new Date("2026-06-01T12:00:00.000Z");
    return {
      id,
      userId: "user-1",
      label: "Workbench Pi",
      runtimeKind: "local_agent",
      status: "online",
      trusted: true,
      defaultPermissions: { read: true, write: true, shell: true, gui: true },
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
  }

  function createDeviceEvent(id = "event-1", receivedAt = new Date("2026-06-01T12:00:00.000Z")): ConnectedDeviceEvent {
    return {
      id,
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      eventType: "sensor.motion.detected",
      ingressTransport: "local_agent_websocket",
      severity: "info",
      occurredAt: receivedAt,
      receivedAt,
    };
  }

  it("creates embedded HTTP enrollments with embedded credential scopes", async () => {
    const { service } = createService();

    const enrollment = await service.createEnrollment("user-1", {
      label: "Standalone Arduino",
      deviceKind: "arduino_uno_r4_wifi",
      runtimeKind: "embedded_http",
    });
    const redeemed = await service.redeemEnrollment({
      code: enrollment.userCode,
      deviceName: "Arduino UNO R4 WiFi",
      platform: "arduino",
      client: { kind: "embedded-http", version: "0.1.0" },
    });

    expect(redeemed.device.runtimeKind).to.equal("embedded_http");
    expect(redeemed.credential.scopes).to.deep.equal(["embedded.session:create", "embedded.check_in"]);
  });

  it("persists targeted WebSocket commands idempotently and rejects conflicting command IDs", async () => {
    const { repository, service } = createService();
    const device = createDevice();
    device.transport = "local_agent_websocket";
    device.supportedActions = ["camera_capture_image"];
    device.actionAvailability = [{
      action: "camera_capture_image",
      status: "available",
      updatedAt: new Date().toISOString(),
    }];
    repository.devices.set(device.id, device);
    const commandId = "11111111-1111-5111-8111-111111111111";

    const first = await service.enqueueCommand("user-1", {
      commandId,
      deviceId: device.id,
      action: "camera_capture_image",
      payload: { width: 640 },
      requiredPermission: "read",
      idempotencyKey: "camera-1",
    });
    const replay = await service.enqueueCommand("user-1", {
      commandId,
      deviceId: device.id,
      action: "camera_capture_image",
      payload: { width: 640 },
      requiredPermission: "read",
      idempotencyKey: "camera-1",
    });

    expect(replay).to.equal(first);
    await expect(service.enqueueCommand("user-1", {
      commandId,
      deviceId: device.id,
      action: "camera_capture_image",
      payload: { width: 1280 },
      requiredPermission: "read",
      idempotencyKey: "camera-1",
    })).to.be.rejectedWith("already used for different input");

    const completed = await service.completeDirectCommand("user-1", {
      deviceId: device.id,
      commandId,
      status: "succeeded",
      resultPayload: { mediaId: "media-1" },
    });
    expect(completed.status).to.equal("succeeded");
    expect(completed.resultPayload).to.deep.equal({ mediaId: "media-1" });
  });

  it("reserves long command leases for workspace operations and keeps ordinary device actions capped", async () => {
    const { repository, service } = createService();
    const device = createDevice();
    device.transport = "local_agent_websocket";
    device.supportedActions = ["local_agent_code_workspace", "camera_capture_image"];
    device.actionAvailability = device.supportedActions.map(action => ({
      action, status: "available", updatedAt: new Date().toISOString(),
    }));
    repository.devices.set(device.id, device);
    for (const action of device.supportedActions) {
      const command = await service.enqueueCommand("user-1", {
        deviceId: device.id, action, requiredPermission: "write", timeoutMs: 3600_000,
      });
      expect(command.expiresAt.getTime() - command.createdAt.getTime())
        .to.equal(action === "local_agent_code_workspace" ? 1800_000 : 120_000);
    }
  });

  it("rejects direct completion for another owner or non-WebSocket transport", async () => {
    const { repository, service } = createService();
    const device = createDevice();
    device.transport = "local_agent_websocket";
    device.supportedActions = ["camera_capture_image"];
    device.actionAvailability = [{
      action: "camera_capture_image",
      status: "available",
      updatedAt: new Date().toISOString(),
    }];
    repository.devices.set(device.id, device);
    const command = await service.enqueueCommand("user-1", {
      deviceId: device.id,
      action: "camera_capture_image",
      requiredPermission: "read",
    });

    await expect(service.completeDirectCommand("user-2", {
      deviceId: device.id,
      commandId: command.id,
      status: "succeeded",
    })).to.be.rejectedWith("Connected device not found");

    repository.devices.set(device.id, { ...device, transport: "mqtt" });
    await expect(service.completeDirectCommand("user-1", {
      deviceId: device.id,
      commandId: command.id,
      status: "succeeded",
    })).to.be.rejectedWith("not using the direct transport");
  });

  it("creates embedded sessions, leases commands, and completes results idempotently", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", {
      label: "Standalone Arduino",
      deviceKind: "arduino_uno_r4_wifi",
      runtimeKind: "embedded_http",
    });
    const redeemed = await service.redeemEnrollment({
      code: enrollment.userCode,
      deviceName: "Arduino UNO R4 WiFi",
      platform: "arduino",
      client: { kind: "embedded-http", version: "0.1.0" },
    });

    const session = await service.createEmbeddedDeviceSessionWithDeviceKey(redeemed.deviceKey, {
      firmwareVersion: "0.1.0",
      supportedActions: ["led_set_state"],
      actionDescriptors: [{
        action: "led_set_state",
        capability: "led",
        capabilityLabel: "LED",
        label: "Set LED",
        kind: "actuator",
        parameters: [{ name: "on", label: "On", type: "boolean", required: true }],
      }],
      supportedEvents: ["button.pressed"],
      eventDescriptors: [{ event: "button.pressed", capability: "button", capabilityLabel: "Button", label: "Button pressed" }],
    });
    const audit = await service.startActionAudit({
      userId: "user-1",
      deviceId: redeemed.device.id,
      runtimeKind: "embedded_http",
      action: "led_set_state",
      permissionCategory: "write",
    });
    const command = await service.enqueueCommand("user-1", {
      deviceId: redeemed.device.id,
      actionAuditId: audit?.id,
      action: "led_set_state",
      payload: { on: true },
      requiredPermission: "write",
      timeoutMs: 5_000,
    });

    const firstCheckIn = await service.checkInEmbeddedDeviceWithDeviceKey(redeemed.deviceKey, {
      sessionId: session.sessionId,
      events: [{ event: "button.pressed", payload: { button: "A" } }],
    });
    expect(firstCheckIn.commands).to.have.length(1);
    expect(firstCheckIn.commands[0].id).to.equal(command.id);
    expect(firstCheckIn.commands[0].payload).to.deep.equal({ on: true });
    expect(repository.events.size).to.equal(1);

    await service.checkInEmbeddedDeviceWithDeviceKey(redeemed.deviceKey, {
      sessionId: session.sessionId,
      results: [{ commandId: command.id, success: true, payload: { on: true } }],
    });
    await service.checkInEmbeddedDeviceWithDeviceKey(redeemed.deviceKey, {
      sessionId: session.sessionId,
      results: [{ commandId: command.id, success: true, payload: { on: true } }],
    });

    const completed = await repository.findCommandById(command.id);
    expect(completed?.status).to.equal("succeeded");
    expect(completed?.resultPayload).to.deep.equal({ on: true });
    expect(repository.audits.get(audit!.id)?.status).to.equal("success");
  });

  it("persists MQTT cancellation with honest outcome certainty and leases it once", async () => {
    const mqttProvisioner = {
      prepareGateway: async () => undefined,
      provision: async ({ deviceId }: { deviceId: string }) => ({
        brokerCredentialId: "broker-device:role-device",
        brokerUrl: "mqtt://127.0.0.1:1883",
        clientId: `mqtt-${deviceId}`,
        username: "broker-device",
        password: "test-secret",
        topicRoot: "gaia/v1",
        protocolVersion: 5 as const,
      }),
      revoke: async () => undefined,
    };
    const { repository, service } = createService(mqttProvisioner);
    const enrollment = await service.createEnrollment("user-1", { transport: "mqtt" });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });
    await repository.updateDevice(redeemed.device.id, "user-1", {
      status: "online",
      supportedActions: ["led_set_state"],
      actionAvailability: [{ action: "led_set_state", status: "available", updatedAt: new Date().toISOString() }],
    });
    const command = await service.enqueueCommand("user-1", {
      deviceId: redeemed.device.id,
      action: "led_set_state",
      payload: { on: true },
      requiredPermission: "write",
    });

    const canceledBeforeDispatch = await service.cancelCommand("user-1", redeemed.device.id, command.id);
    expect(canceledBeforeDispatch.status).to.equal("canceled");
    expect(canceledBeforeDispatch.outcomeCertainty).to.equal("known");
    const cancellationLease = await repository.leaseCommandCancellationsForTransport({
      transport: "mqtt",
      limit: 10,
      now: new Date(),
      leaseExpiresAt: new Date(Date.now() + 5_000),
    });
    expect(cancellationLease.map(item => item.id)).to.deep.equal([command.id]);
    expect(await repository.markCommandCancellationDispatched({ commandId: command.id, dispatchedAt: new Date() })).to.equal(true);
    expect(await repository.markCommandCancellationDispatched({ commandId: command.id, dispatchedAt: new Date() })).to.equal(false);

    const dispatched = await service.enqueueCommand("user-1", {
      deviceId: redeemed.device.id,
      action: "led_set_state",
      payload: { on: false },
      requiredPermission: "write",
    });
    await repository.leaseCommandsForTransport({
      transport: "mqtt",
      limit: 10,
      now: new Date(),
      leaseExpiresAt: new Date(Date.now() + 5_000),
    });
    const canceledAfterDispatch = await service.cancelCommand("user-1", redeemed.device.id, dispatched.id);
    expect(canceledAfterDispatch.outcomeCertainty).to.equal("outcome_unknown");
  });

  it("reconciles expired pending MQTT broker credentials without exposing broker secrets", async () => {
    const revoke = sinon.stub().resolves();
    const { repository, service } = createService({
      prepareGateway: async () => undefined,
      provision: sinon.stub(),
      revoke,
    });
    const device = createDevice();
    device.transport = "mqtt";
    repository.devices.set(device.id, device);
    const expiredAt = new Date(Date.now() - 60_000);
    const credential: ConnectedDeviceCredential = {
      id: "credential-expired",
      userId: device.userId,
      deviceId: device.id,
      method: "device_key",
      transport: "mqtt",
      brokerCredentialId: "broker-expired:role-expired",
      activationStatus: "pending",
      keyHash: "hash",
      keyPrefix: "prefix",
      scopes: ["local_agent.connect"],
      expiresAt: expiredAt,
      createdAt: expiredAt,
      updatedAt: expiredAt,
    };
    repository.credentials.set(credential.id, credential);

    expect(await service.reconcileMqttBrokerCredentials()).to.equal(1);
    expect(revoke.calledOnceWithExactly("broker-expired:role-expired")).to.equal(true);
    expect(repository.credentials.get(credential.id)?.brokerRevokedAt).to.be.instanceOf(Date);
    expect(repository.credentials.get(credential.id)?.revokedAt).to.be.instanceOf(Date);
  });

  it("creates event watcher rules with production attempt-control defaults", async () => {
    const { watcherService } = createWatcherHarness();

    const watcher = await watcherService.createRule("user-1", {
      eventType: "sensor.motion.detected",
    });

    expect(watcher.rule.cooldownSeconds).to.equal(300);
    expect(watcher.rule.failureBackoffSeconds).to.equal(60);
    expect(watcher.rule.hourlyAttemptLimit).to.equal(12);
    expect(watcher.rule.effects[0].delaySeconds).to.be.undefined;
    expect(watcher.attemptCount).to.equal(0);
    expect(watcher.triggerCount).to.equal(0);
  });

  it("normalizes optional effect delays", async () => {
    const { watcherService } = createWatcherHarness();

    const watcher = await watcherService.createRule("user-1", {
      eventType: "sensor.motion.cleared",
      effects: [{
        id: "effect-action",
        type: "invoke_device_action",
        enabled: true,
        required: true,
        delaySeconds: 4,
        target: { kind: "event_device" },
        action: "lights_turn_off",
        requiredPermission: "write",
      }],
    });

    expect(watcher.rule.effects[0].delaySeconds).to.equal(4);
    expect(watcher.rule.cooldownSeconds).to.equal(5);
  });

  it("accepts high hourly attempt limits within the production cap", async () => {
    const { watcherService } = createWatcherHarness();

    const watcher = await watcherService.createRule("user-1", {
      eventType: "sensor.motion.detected",
      hourlyAttemptLimit: 1000,
    });

    expect(watcher.rule.hourlyAttemptLimit).to.equal(1000);
  });

  it("records delayed attempts immediately and runs delayed device-action effects", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-06-01T12:00:00.000Z").getTime() });
    try {
      const { repository, watcherService, invokeAction } = createWatcherHarness();
      await repository.createDevice({
        ...createDevice(),
        supportedActions: ["lights_turn_off"],
        defaultPermissions: { read: true, write: true, shell: false, gui: false },
      });
      const watcher = await watcherService.createRule("user-1", {
        deviceId: "device-1",
        eventType: "sensor.motion.cleared",
        effects: [{
          id: "effect-action",
          type: "invoke_device_action",
          enabled: true,
          required: true,
          delaySeconds: 4,
          target: { kind: "event_device" },
          action: "lights_turn_off",
          requiredPermission: "write",
        }],
      });

      const evaluation = watcherService.evaluateEvent({
        ...createDeviceEvent("event-cleared"),
        eventType: "sensor.motion.cleared",
      });
      await clock.tickAsync(0);

      const pendingExecution = [...repository.watcherExecutions.values()][0];
      expect(pendingExecution.status).to.equal("pending");
      expect(invokeAction.callCount).to.equal(0);

      await clock.tickAsync(3999);
      expect(invokeAction.callCount).to.equal(0);

      await clock.tickAsync(1);
      await evaluation;

      const updated = await repository.findEventWatcherById("user-1", watcher.id);
      const parentExecution = [...repository.watcherExecutions.values()][0];
      const effectExecution = [...repository.watcherEffectExecutions.values()][0];
      expect(parentExecution.status).to.equal("success");
      expect(effectExecution.status).to.equal("success");
      sinon.assert.calledOnceWithMatch(invokeAction, "user-1", sinon.match({
        deviceId: "device-1",
        action: "lights_turn_off",
      }));
      expect(updated?.attemptCount).to.equal(1);
      expect(updated?.triggerCount).to.equal(1);
    } finally {
      clock.restore();
    }
  });

  it("continues evaluating other rules and retries the event when one rule fails", async () => {
    const { repository, watcherService, createNotification } =
      createWatcherHarness();
    await repository.createDevice(createDevice());
    const failingRule = await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.motion.detected",
      cooldownSeconds: 0,
      effects: [{
        id: "failing-effect",
        type: "notify",
        enabled: true,
        required: true,
        delivery: "notification_only",
      }],
    });
    await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.motion.detected",
      cooldownSeconds: 0,
      effects: [{
        id: "successful-effect",
        type: "notify",
        enabled: true,
        required: true,
        delivery: "notification_only",
      }],
    });
    const reserveOriginal = repository.reserveEventWatcherExecution.bind(repository);
    sinon.stub(repository, "reserveEventWatcherExecution").callsFake(async input => {
        if (input.watcher.id === failingRule.id) {
          throw new TypeError("transient database failure");
        }
        return reserveOriginal(input);
      });

    let failure: unknown;
    try {
      await watcherService.evaluateEvent(createDeviceEvent());
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AggregateError);
    sinon.assert.calledOnce(createNotification);
  });

  it("rejects invalid effect delays", async () => {
    const { watcherService } = createWatcherHarness();

    await expect(watcherService.createRule("user-1", {
      eventType: "sensor.motion.cleared",
      effects: [{
        id: "effect-action",
        type: "invoke_device_action",
        enabled: true,
        required: true,
        delaySeconds: 301,
        target: { kind: "event_device" },
        action: "lights_turn_off",
        requiredPermission: "write",
      }],
    })).to.be.rejectedWith("effect delay");
  });

  it("updates watcher attempt and success state after successful delivery", async () => {
    const { repository, watcherService } = createWatcherHarness();
    await repository.createDevice(createDevice());
    const watcher = await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.motion.detected",
      cooldownSeconds: 0,
      effects: [{ id: "effect-1", type: "notify", enabled: true, required: true, delivery: "notification_only" }],
    });
    const event = createDeviceEvent();

    await watcherService.evaluateEvent(event);

    const updated = await repository.findEventWatcherById("user-1", watcher.id);
    expect(repository.watcherExecutions.size).to.equal(1);
    expect([...repository.watcherExecutions.values()][0].status).to.equal("success");
    expect(updated?.attemptCount).to.equal(1);
    expect(updated?.triggerCount).to.equal(1);
    expect(updated?.lastAttemptedAt).to.be.instanceOf(Date);
    expect(updated?.lastTriggeredAt?.getTime()).to.equal(event.receivedAt.getTime());
    expect(updated?.lastError).to.be.null;
    expect(updated?.lastErrorAt).to.be.null;
  });

  it("runs ordered notify and device-action effects as one successful watcher attempt", async () => {
    const { repository, watcherService, createNotification, invokeAction } = createWatcherHarness();
    await repository.createDevice({
      ...createDevice(),
      supportedActions: ["lights_turn_on"],
      defaultPermissions: { read: true, write: true, shell: false, gui: false },
    });
    const watcher = await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.motion.detected",
      cooldownSeconds: 0,
      effects: [
        { id: "effect-notify", type: "notify", enabled: true, required: true, delivery: "notification_only" },
        {
          id: "effect-action",
          type: "invoke_device_action",
          enabled: true,
          required: true,
          target: { kind: "event_device" },
          action: "lights_turn_on",
          payload: { zone: "motion" },
          requiredPermission: "write",
        },
      ],
    });

    await watcherService.evaluateEvent(createDeviceEvent());

    const updated = await repository.findEventWatcherById("user-1", watcher.id);
    const parentExecution = [...repository.watcherExecutions.values()][0];
    const effectExecutions = [...repository.watcherEffectExecutions.values()];
    expect(parentExecution.status).to.equal("success");
    expect(effectExecutions.map(execution => execution.effectId)).to.deep.equal(["effect-notify", "effect-action"]);
    expect(effectExecutions.every(execution => execution.status === "success")).to.equal(true);
    expect(createNotification.callCount).to.equal(1);
    sinon.assert.calledOnceWithMatch(invokeAction, "user-1", sinon.match({
      deviceId: "device-1",
      action: "lights_turn_on",
      payload: { zone: "motion" },
      requiredPermission: "write",
    }));
    expect(updated?.attemptCount).to.equal(1);
    expect(updated?.triggerCount).to.equal(1);
  });

  it("records partial watcher attempts when an optional effect fails", async () => {
    const invokeAction = sinon.stub().rejects(new Error("device action failed"));
    const { repository, watcherService } = createWatcherHarness({ invokeAction });
    await repository.createDevice({ ...createDevice(), supportedActions: ["lights_turn_on"] });
    const watcher = await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.motion.detected",
      cooldownSeconds: 0,
      effects: [
        { id: "effect-notify", type: "notify", enabled: true, required: true, delivery: "notification_only" },
        {
          id: "effect-action",
          type: "invoke_device_action",
          enabled: true,
          required: false,
          target: { kind: "event_device" },
          action: "lights_turn_on",
          requiredPermission: "write",
        },
      ],
    });

    await watcherService.evaluateEvent(createDeviceEvent());

    const updated = await repository.findEventWatcherById("user-1", watcher.id);
    const parentExecution = [...repository.watcherExecutions.values()][0];
    const effectExecutions = [...repository.watcherEffectExecutions.values()];
    expect(parentExecution.status).to.equal("partial");
    expect(effectExecutions.map(execution => execution.status)).to.deep.equal(["success", "outcome_unknown"]);
    expect(updated?.attemptCount).to.equal(1);
    expect(updated?.triggerCount).to.equal(0);
    expect(updated?.lastError).to.contain("device action failed");
  });

  it("rejects unsupported device-action effects without blocking device event storage", async () => {
    const { repository, watcherService, invokeAction } = createWatcherHarness();
    await repository.createDevice({ ...createDevice(), supportedActions: ["lights_turn_off"] });
    const watcher = await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.motion.detected",
      cooldownSeconds: 0,
      effects: [{
        id: "effect-action",
        type: "invoke_device_action",
        enabled: true,
        required: true,
        target: { kind: "event_device" },
        action: "lights_turn_on",
        requiredPermission: "write",
      }],
    });

    await watcherService.evaluateEvent(createDeviceEvent());

    const updated = await repository.findEventWatcherById("user-1", watcher.id);
    const parentExecution = [...repository.watcherExecutions.values()][0];
    expect(parentExecution.status).to.equal("error");
    expect(invokeAction.callCount).to.equal(0);
    expect(updated?.attemptCount).to.equal(1);
    expect(updated?.triggerCount).to.equal(0);
    expect(updated?.lastError).to.contain("does not support action lights_turn_on");
  });

  it("matches device rule condition paths with or without a payload prefix", async () => {
    const { repository, watcherService, createNotification } = createWatcherHarness();
    await repository.createDevice(createDevice());
    await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.temperature.reading",
      cooldownSeconds: 0,
      condition: { operator: "number_greater_than", path: "payload.celsius", value: 20 },
      effects: [{ id: "effect-1", type: "notify", enabled: true, required: true, delivery: "notification_only" }],
    });
    await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.temperature.reading",
      cooldownSeconds: 0,
      condition: { operator: "payload_equals", path: "source", value: "virtual-temperature" },
      effects: [{ id: "effect-2", type: "notify", enabled: true, required: true, delivery: "notification_only" }],
    });

    await watcherService.evaluateEvent({
      ...createDeviceEvent("event-temperature"),
      eventType: "sensor.temperature.reading",
      payload: { celsius: 22.4, source: "virtual-temperature" },
    });

    expect(createNotification.callCount).to.equal(2);
    expect(repository.watcherExecutions.size).to.equal(2);
  });

  it("backs off after failed watcher delivery without creating another attempt", async () => {
    const createNotification = sinon.stub();
    createNotification.onFirstCall().rejects(new Error("notification backend unavailable"));
    createNotification.onSecondCall().resolves({ id: "notification-2" });
    const { repository, watcherService } = createWatcherHarness({ createNotification });
    await repository.createDevice(createDevice());
    const watcher = await watcherService.createRule("user-1", {
      deviceId: "device-1",
      eventType: "sensor.motion.detected",
      cooldownSeconds: 0,
      failureBackoffSeconds: 60,
      effects: [{ id: "effect-1", type: "notify", enabled: true, required: true, delivery: "notification_only" }],
    });

    await watcherService.evaluateEvent(createDeviceEvent("event-1"));
    await watcherService.evaluateEvent(createDeviceEvent("event-2", new Date("2026-06-01T12:00:01.000Z")));

    const updated = await repository.findEventWatcherById("user-1", watcher.id);
    expect(createNotification.callCount).to.equal(1);
    expect(repository.watcherExecutions.size).to.equal(1);
    expect([...repository.watcherExecutions.values()][0].status).to.equal("error");
    expect(updated?.attemptCount).to.equal(1);
    expect(updated?.triggerCount).to.equal(0);
    expect(updated?.lastErrorAt).to.be.instanceOf(Date);
    expect(updated?.lastError).to.contain("notification backend unavailable");
  });

  it("registers a new local-agent hello as a durable device and connection", async () => {
    const { repository, service } = createService();

    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      label: "Desktop",
      hello: {
        deviceName: "DESKTOP",
        platform: "win32",
        allowedRoots: ["C:/code"],
        workingDirectory: "C:/code/project",
        permissions: { shell: false },
        client: { kind: "local-agent", version: "1.0.0" },
        supportedActions: ["lights_turn_on"],
        actionAvailability: [{
          action: "lights_turn_on",
          status: "degraded",
          reason: "bridge warming up",
          updatedAt: new Date().toISOString(),
        }],
      },
    });

    expect(repository.devices.size).to.equal(1);
    expect(result.device.label).to.equal("Desktop");
    expect(result.device.status).to.equal("online");
    expect(result.device.defaultPermissions.shell).to.equal(false);
    expect(result.connection.deviceId).to.equal(result.device.id);
    expect(result.connection.sessionId).to.equal("session-1");
    expect((await service.getInvocationSession("session-1"))?.actionAvailability?.[0])
      .to.deep.include({
        action: "lights_turn_on",
        status: "degraded",
        reason: "bridge warming up",
      });
  });

  it("rejects actions while the device transport is offline even when capability health is available", async () => {
    const { repository, service } = createService();
    const device = createDevice();
    device.status = "offline";
    device.supportedActions = ["lights_turn_off"];
    device.actionAvailability = [{
      action: "lights_turn_off",
      status: "available",
      updatedAt: new Date().toISOString(),
    }];
    repository.devices.set(device.id, device);

    await expect(service.assertDeviceActionAvailable(
      device.userId,
      device.id,
      "lights_turn_off",
    )).to.be.rejectedWith("Connected device is offline");
  });

  it("preserves structured driver availability reasons for safe tool explanations", async () => {
    const { repository, service } = createService();
    const device = createDevice();
    device.status = "online";
    device.supportedActions = ["sensor_read_temperature"];
    device.actionAvailability = [{
      action: "sensor_read_temperature",
      status: "unavailable",
      reason: "temperature_driver_unconfigured",
      updatedAt: new Date().toISOString(),
    }];
    repository.devices.set(device.id, device);

    await expect(service.assertDeviceActionAvailable(device.userId, device.id, "sensor_read_temperature"))
      .to.be.rejected.and.eventually.include({
        code: "connected_device_action_unavailable",
      }).and.have.nested.property("details.reason", "temperature_driver_unconfigured");
  });

  it("persists Linux runtime metadata and prevents privilege rebinding", async () => {
    const { service } = createService();
    const runtime = {
      name: "linux" as const,
      instance: "kali-pi",
      profile: "Lab workstation",
      executionIdentity: "desktop_user" as const,
      effectiveUserClass: "non_root" as const,
      displayBackend: "x11" as const,
    };
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-linux-1",
      hello: {
        deviceName: "kali-pi",
        deviceKind: "linux_agent",
        runtime,
      },
    });

    expect(first.connection.metadata?.runtime).to.deep.equal(runtime);
    await expect(service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-linux-2",
      deviceId: first.device.id,
      hello: {
        deviceName: "kali-pi",
        deviceKind: "linux_agent",
        runtime: {
          ...runtime,
          executionIdentity: "privileged",
          effectiveUserClass: "root",
        },
      },
    })).to.be.rejectedWith(/runtime binding does not match its credential/);
  });

  it("does not mutate device capabilities when an atomic connection claim loses", async () => {
    const { repository, service } = createService();
    const runtime = {
      name: "linux" as const,
      instance: "kali-pi",
      executionIdentity: "desktop_user" as const,
      effectiveUserClass: "non_root" as const,
      displayBackend: "x11" as const,
    };
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-linux-winner",
      hello: {
        deviceName: "original-device",
        deviceKind: "linux_agent",
        runtime,
        supportedActions: ["local_agent_read_file"],
      },
    });
    sinon.stub(repository, "activateLocalAgentConnection").resolves(null);

    await expect(service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-linux-loser",
      deviceId: first.device.id,
      hello: {
        deviceName: "losing-device",
        deviceKind: "linux_agent",
        runtime,
        supportedActions: ["local_agent_execute_shell_command"],
      },
    })).to.be.rejectedWith(/session changed during connection/);

    const persisted = await repository.findDeviceById("user-1", first.device.id);
    expect(persisted?.deviceName).to.equal("original-device");
    expect(persisted?.supportedActions).to.deep.equal(["local_agent_read_file"]);
  });

  it("requires an exact device target when multiple devices support an action", async () => {
    const { service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-target-1",
      hello: { supportedActions: ["local_agent_read_file"] },
    });
    const second = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-target-2",
      hello: { supportedActions: ["local_agent_read_file"] },
    });

    let targetError: unknown;
    try {
      await service.resolveInvocationSession({
        userId: "user-1",
        action: "local_agent_read_file",
      });
    } catch (error) {
      targetError = error;
    }
    expect(targetError).to.have.property("statusCode", 409);
    expect(targetError).to.have.property("code", "connected_device_target_required");
    expect((await service.resolveInvocationSession({
      userId: "user-1",
      deviceId: second.device.id,
      action: "local_agent_read_file",
    }))?.deviceId).to.equal(second.device.id);
    expect(first.device.id).to.not.equal(second.device.id);
  });

  it("promotes a durable pending session without creating a duplicate connection", async () => {
    const { repository, service } = createService();
    const pending = await service.createPendingInvocationSession({
      sessionId: "session-pending",
      userId: "user-1",
      label: "Desktop",
      conversationId: "conversation-1",
      expiresAt: new Date(Date.now() + 60_000),
    });

    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: pending.sessionId,
      connectionId: "socket-connection-id",
      hello: { deviceName: "Desktop" },
    });

    expect(repository.connections.size).to.equal(1);
    expect(result.connection.id).to.equal(pending.sessionId);
    expect(result.connection.status).to.equal("connected");
    expect(result.connection.conversationId).to.equal("conversation-1");
    expect(await service.getInvocationSession(pending.sessionId))
      .to.deep.include({
        sessionId: pending.sessionId,
        userId: "user-1",
        status: "connected",
      });
  });

  it("persists device identity metadata and updates component health from device events", async () => {
    const { repository, service } = createService();

    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      label: "Workbench Pi",
      hello: {
        deviceName: "workbench-pi",
        platform: "linux",
        identityMode: "standalone",
        transport: "local_agent_websocket",
        physicalLink: "websocket",
        components: [{
          id: "arduino-uno-usb-0",
          type: "arduino",
          label: "Arduino UNO USB",
          role: "io-coprocessor",
          connection: "usb-serial",
          status: "online",
        }],
      },
    });

    expect(result.device.identityMode).to.equal("standalone");
    expect(result.device.transport).to.equal("local_agent_websocket");
    expect(result.device.physicalLink).to.equal("websocket");
    expect(result.device.components?.[0]).to.deep.include({
      id: "arduino-uno-usb-0",
      type: "arduino",
      status: "online",
    });

    await service.recordDeviceEvent({
      userId: "user-1",
      sessionId: "session-1",
      eventType: "device.component.status",
      payload: {
        componentId: "arduino-uno-usb-0",
        status: "degraded",
        details: { reason: "serial command failed" },
      },
      occurredAt: "2026-07-08T12:00:00.000Z",
    });

    const updated = repository.devices.get(result.device.id);
    expect(updated?.components?.[0].status).to.equal("degraded");
    expect(updated?.components?.[0].lastSeenAt).to.equal("2026-07-08T12:00:00.000Z");
    expect(updated?.components?.[0].details).to.deep.equal({ reason: "serial command failed" });
  });

  it("refreshes local-agent capabilities and action availability for a live session", async () => {
    const { repository, service } = createService();

    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      label: "Workbench Pi",
      hello: {
        deviceName: "workbench-pi",
        platform: "linux",
        identityMode: "standalone",
        transport: "local_agent_websocket",
        physicalLink: "websocket",
      },
    });

    const refreshed = await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 1,
      correlationId: "cap.test.1",
      supportedActions: ["arduino_led_set_state"],
      actionDescriptors: [{
        action: "arduino_led_set_state",
        capability: "arduino",
        capabilityLabel: "Arduino",
        label: "Set Arduino built-in LED",
        kind: "actuator",
      }],
      components: [{
        id: "arduino-uno-usb-0",
        type: "arduino",
        label: "Arduino UNO USB",
        role: "io-coprocessor",
        connection: "usb-serial",
        status: "online",
      }],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "available",
        componentId: "arduino-uno-usb-0",
        updatedAt: "2026-07-08T12:00:00.000Z",
      }],
    });

    expect(refreshed.device.id).to.equal(result.device.id);
    expect(refreshed.ack.status).to.equal("accepted");
    expect(refreshed.ack.snapshotVersion).to.equal(1);
    expect(refreshed.device.identityMode).to.equal("standalone");
    expect(refreshed.device.supportedActions).to.deep.equal(["arduino_led_set_state"]);
    expect(refreshed.device.components?.[0]).to.deep.include({
      id: "arduino-uno-usb-0",
      status: "online",
    });
    expect(refreshed.device.actionAvailability?.[0]).to.deep.include({
      action: "arduino_led_set_state",
      status: "available",
      componentId: "arduino-uno-usb-0",
    });

    const updatedConnection = [...repository.connections.values()].find(connection => connection.sessionId === "session-1");
    expect(updatedConnection?.actionAvailability?.[0].status).to.equal("available");
    expect(updatedConnection?.capabilitySnapshotVersion).to.equal(1);
    expect(repository.devices.get(result.device.id)?.capabilitySnapshotConnectionId).to.equal("connection-1");
  });

  it("rejects late capability snapshots that would roll availability backward", async () => {
    const { repository, service } = createService();

    const registered = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      hello: { deviceName: "workbench-pi", platform: "linux" },
    });

    const v1 = await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 1,
      correlationId: "cap.test.1",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "unavailable",
        reason: "offline",
        updatedAt: "2026-07-08T12:00:00.000Z",
      }],
    });
    expect(v1.ack.status).to.equal("accepted");

    const v2 = await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 2,
      correlationId: "cap.test.2",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "available",
        updatedAt: "2026-07-08T12:00:05.000Z",
      }],
    });
    expect(v2.ack.status).to.equal("accepted");

    const lateV1 = await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 1,
      correlationId: "cap.test.1",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "unavailable",
        reason: "late stale retry",
        updatedAt: "2026-07-08T12:00:10.000Z",
      }],
    });

    expect(lateV1.ack.status).to.equal("stale");
    expect(lateV1.ack.lastAcceptedVersion).to.equal(2);
    const device = repository.devices.get(registered.device.id);
    expect(device?.capabilitySnapshotVersion).to.equal(2);
    expect(device?.actionAvailability?.[0].status).to.equal("available");
  });

  it("acks duplicate capability snapshots only when the correlation id matches", async () => {
    const { repository, service } = createService();

    const registered = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      hello: { deviceName: "workbench-pi", platform: "linux" },
    });

    const original = await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 1,
      correlationId: "cap.test.1",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "available",
        updatedAt: "2026-07-08T12:00:00.000Z",
      }],
    });
    expect(original.ack.status).to.equal("accepted");

    const duplicate = await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 1,
      correlationId: "cap.test.1",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "available",
        updatedAt: "2026-07-08T12:00:01.000Z",
      }],
    });
    expect(duplicate.ack.status).to.equal("duplicate");

    const mismatchedCorrelation = await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 1,
      correlationId: "cap.test.1-different",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "unavailable",
        reason: "should not overwrite",
        updatedAt: "2026-07-08T12:00:02.000Z",
      }],
    });

    expect(mismatchedCorrelation.ack.status).to.equal("stale");
    expect(mismatchedCorrelation.ack.lastAcceptedVersion).to.equal(1);
    const device = repository.devices.get(registered.device.id);
    expect(device?.capabilitySnapshotCorrelationId).to.equal("cap.test.1");
    expect(device?.actionAvailability?.[0].status).to.equal("available");
  });

  it("prevents an older connection from overwriting a newer connection capability snapshot", async () => {
    const { repository, service } = createService();

    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      hello: { deviceName: "workbench-pi", platform: "linux" },
    });
    await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 1,
      correlationId: "cap.old.1",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "unavailable",
        reason: "offline",
        updatedAt: "2026-07-08T12:00:00.000Z",
      }],
    });

    const second = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      connectionId: "connection-2",
      deviceId: first.device.id,
      hello: { deviceName: "workbench-pi", platform: "linux" },
    });
    await service.refreshDeviceCapabilities("session-2", {
      snapshotVersion: 1,
      correlationId: "cap.new.1",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "available",
        updatedAt: "2026-07-08T12:00:05.000Z",
      }],
    });

    const oldRetry = await service.refreshDeviceCapabilities("session-1", {
      snapshotVersion: 2,
      correlationId: "cap.old.2",
      supportedActions: ["arduino_led_set_state"],
      actionAvailability: [{
        action: "arduino_led_set_state",
        status: "unavailable",
        reason: "old connection retry",
        updatedAt: "2026-07-08T12:00:10.000Z",
      }],
    });

    expect(oldRetry.ack.status).to.equal("superseded");
    const device = repository.devices.get(second.device.id);
    expect(device?.capabilitySnapshotConnectionId).to.equal("connection-2");
    expect(device?.actionAvailability?.[0].status).to.equal("available");
  });

  it("reconnects with the same device id but creates a new connection", async () => {
    const { repository, service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP", platform: "win32" },
    });

    const second = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      deviceId: first.device.id,
      hello: { deviceName: "DESKTOP", platform: "win32" },
    });

    expect(second.device.id).to.equal(first.device.id);
    expect(repository.connections.size).to.equal(2);
    expect(second.connection.sessionId).to.equal("session-2");
  });

  it("preserves established device identity when a runtime reconnects with generic defaults", async () => {
    const { service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      label: "Raspberry Pi hardware Trixie",
      hello: { deviceName: "pi-trixie", platform: "linux" },
    });

    const second = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      deviceId: first.device.id,
      label: "Raspberry Pi hardware device runtime",
      hello: { deviceName: "Raspberry Pi hardware", platform: "linux" },
    });

    expect(second.device.label).to.equal("Raspberry Pi hardware Trixie");
    expect(second.device.deviceName).to.equal("pi-trixie");
    expect(second.connection.label).to.equal("Raspberry Pi hardware device runtime");
    expect(second.connection.metadata?.deviceName).to.equal("Raspberry Pi hardware");
  });

  it("reactivates the same disconnected MQTT session without weakening other transports", async () => {
    const { repository, service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "mqtt-session-1",
      hello: { deviceName: "Workbench Pi", transport: "mqtt" },
    });
    await service.markConnectionDisconnected("mqtt-session-1");

    const reconnected = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "mqtt-session-1",
      deviceId: first.device.id,
      reconnectDisconnectedMqttSession: true,
      hello: { deviceName: "Workbench Pi", transport: "mqtt" },
    });

    expect(reconnected.connection.status).to.equal("connected");
    expect(reconnected.connection.sessionId).to.equal("mqtt-session-1");
    expect(repository.connections.size).to.equal(1);

    await service.markConnectionDisconnected("mqtt-session-1");
    await expect(service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "mqtt-session-1",
      deviceId: first.device.id,
      reconnectDisconnectedMqttSession: true,
      hello: { deviceName: "Workbench Pi", transport: "local_agent_websocket" },
    })).to.be.rejectedWith("not eligible");
  });

  it("preserves advertised actions when an offline device reconnects without explicit availability", async () => {
    const { repository, service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedActions: ["sensor_read_temperature"],
      },
    });

    await service.markConnectionDisconnected("session-1");
    expect(repository.devices.get(first.device.id)).to.deep.include({ status: "offline" });
    expect(repository.devices.get(first.device.id)?.actionAvailability).to.be.undefined;

    const second = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      deviceId: first.device.id,
      hello: {
        deviceName: "Workbench Pi",
        supportedActions: ["sensor_read_temperature"],
      },
    });

    expect(second.device.actionAvailability?.[0]).to.deep.include({
      action: "sensor_read_temperature",
      status: "available",
    });
    expect(second.device.actionAvailability?.[0]).not.to.have.property("reason");
    expect(second.connection.actionAvailability).to.be.undefined;
  });

  it("lists devices with their latest connection without per-device connection lookups", async () => {
    const { repository, service } = createService();
    const listConnectionsSpy = sinon.spy(repository, "listConnections");
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP", platform: "win32" },
    });
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      deviceId: first.device.id,
      hello: { deviceName: "DESKTOP", platform: "win32" },
    });
    await repository.updateConnectionBySessionId("session-2", {
      createdAt: new Date(Date.now() + 1_000),
      updatedAt: new Date(Date.now() + 1_000),
    });
    listConnectionsSpy.resetHistory();

    const devices = await service.listDevices("user-1");

    expect(devices).to.have.length(1);
    expect(devices[0].latestConnection?.sessionId).to.equal("session-2");
    expect(listConnectionsSpy.called).to.equal(false);
  });

  it("rejects reconnect for a revoked device", async () => {
    const { service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    await service.revokeDevice("user-1", first.device.id);

    try {
      await service.registerLocalAgentConnection({
        userId: "user-1",
        sessionId: "session-2",
        deviceId: first.device.id,
        hello: { deviceName: "DESKTOP" },
      });
      expect.fail("Expected revoked device reconnect to fail");
    } catch (error: any) {
      expect(error.message).to.contain("revoked");
    }
  });

  it("forgets revoked devices while preserving detached audit history", async () => {
    const { repository, service } = createService();
    const now = new Date();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    await service.revokeDevice("user-1", result.device.id);
    await repository.createCredential({
      id: "credential-1",
      userId: "user-1",
      deviceId: result.device.id,
      method: "device_key",
      transport: "local_agent_websocket",
      activationStatus: "active",
      keyHash: "hash",
      keyPrefix: "gdk_test",
      scopes: ["local_agent.session:create"],
      revokedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await repository.createEnrollment({
      id: "enrollment-1",
      userId: "user-1",
      status: "consumed",
      runtimeKind: "local_agent",
      requestedTransport: "local_agent_websocket",
      userCodeHash: "hash",
      userCodeLookupHash: "lookup",
      redeemAttemptCount: 0,
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: now,
      deviceId: result.device.id,
      credentialId: "credential-1",
      createdAt: now,
      updatedAt: now,
    });
    await repository.createAudit({
      id: "audit-1",
      userId: "user-1",
      deviceId: result.device.id,
      connectionId: result.connection.id,
      sessionId: "session-1",
      runtimeKind: "local_agent",
      action: "lights_turn_on",
      permissionCategory: "write",
      status: "success",
      requestedAt: now,
    });
    await repository.createEvent({
      id: "event-1",
      userId: "user-1",
      deviceId: result.device.id,
      connectionId: result.connection.id,
      sessionId: "session-1",
      eventType: "sensor.temperature.reading",
      ingressTransport: "local_agent_websocket",
      payload: { celsius: 22.4 },
      severity: "info",
      occurredAt: now,
      receivedAt: now,
    });

    await service.deleteDevice("user-1", result.device.id);

    expect(await repository.findDeviceById("user-1", result.device.id)).to.be.null;
    expect([...repository.credentials.values()].filter(credential => credential.deviceId === result.device.id)).to.have.length(0);
    expect([...repository.events.values()].filter(event => event.deviceId === result.device.id)).to.have.length(0);
    expect((await repository.findConnectionBySessionId("session-1"))?.deviceId).to.be.undefined;
    expect(repository.enrollments.get("enrollment-1")?.deviceId).to.be.undefined;
    expect(repository.audits.get("audit-1")?.deviceId).to.be.undefined;
  });

  it("disables targeted rules on revoke and deletes them when a revoked device is forgotten", async () => {
    const { repository, service, eventWatcherService } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    const now = new Date();
    const rule: ConnectedDeviceEventWatcher = {
      id: "rule-1",
      userId: "user-1",
      name: "Motion alert",
      enabled: true,
      rule: {
        deviceId: result.device.id,
        eventType: "sensor.motion.detected",
        condition: null,
        cooldownSeconds: 300,
        failureBackoffSeconds: 60,
        hourlyAttemptLimit: 12,
        effects: [{ id: "effect-1", type: "notify", enabled: true, required: true, delivery: "notification_only" }],
        originConversationId: null,
      },
      attemptCount: 0,
      triggerCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await repository.createEventWatcher(rule);

    await service.revokeDevice("user-1", result.device.id);

    expect(eventWatcherService.disableRulesForDevice.calledWith(
      "user-1",
      result.device.id,
      "Connected device was revoked",
    )).to.equal(true);
    expect(await repository.findEventWatcherById("user-1", rule.id)).to.not.be.null;

    await service.deleteDevice("user-1", result.device.id);

    expect(await repository.findEventWatcherById("user-1", rule.id)).to.be.null;
    expect(eventWatcherService.disableRulesForDevice.calledOnce).to.equal(true);
  });

  it("disables targeted rules inside the watcher service", async () => {
    const { repository, watcherService } = createWatcherHarness();
    const now = new Date();
    await repository.createEventWatcher({
      id: "rule-1",
      userId: "user-1",
      name: "Motion alert",
      enabled: true,
      rule: {
        deviceId: "device-1",
        eventType: "sensor.motion.detected",
        condition: null,
        cooldownSeconds: 300,
        failureBackoffSeconds: 60,
        hourlyAttemptLimit: 12,
        effects: [{ id: "effect-1", type: "notify", enabled: true, required: true, delivery: "notification_only" }],
        originConversationId: null,
      },
      attemptCount: 0,
      triggerCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    await watcherService.disableRulesForDevice("user-1", "device-1", "Connected device was revoked");

    const disabled = await repository.findEventWatcherById("user-1", "rule-1");
    expect(disabled?.enabled).to.equal(false);
    expect(disabled?.lastError).to.equal("Connected device was revoked");
  });

  it("rejects forgetting devices that are not revoked", async () => {
    const { service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });

    await expect(service.deleteDevice("user-1", result.device.id)).to.be.rejectedWith("must be revoked");
  });

  it("rejects forgetting devices with revokedAt set but non-revoked status", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    await repository.updateConnectionBySessionId("session-1", {
      status: "disconnected",
      disconnectedAt: new Date(),
      updatedAt: new Date(),
    });
    await repository.updateDevice(result.device.id, "user-1", {
      status: "offline",
      revokedAt: new Date(),
      updatedAt: new Date(),
    });

    await expect(service.deleteDevice("user-1", result.device.id)).to.be.rejectedWith("must be revoked");
  });

  it("rejects forgetting revoked devices with active connections", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    const now = new Date();
    await repository.updateDevice(result.device.id, "user-1", {
      status: "revoked",
      revokedAt: now,
      updatedAt: now,
    });

    await expect(service.deleteDevice("user-1", result.device.id)).to.be.rejectedWith("active connection");
  });

  it("records and completes action audit without storing payload content", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });

    const audit = await service.startActionAudit({
      userId: "user-1",
      sessionId: "session-1",
      action: "local_agent_execute_shell_command",
      permissionCategory: "shell",
      targetSummary: "shell command",
    });
    await service.completeActionAudit(audit?.id, "success");

    const stored = [...repository.audits.values()][0];
    expect(stored.deviceId).to.equal(result.device.id);
    expect(stored.status).to.equal("success");
    expect(stored.targetSummary).to.equal("shell command");
    expect((stored as any).payload).to.be.undefined;
  });

  it("updates liveness from local-agent heartbeat", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    await service.markStaleConnectionsOffline(new Date(Date.now() + 1_000));

    await service.markLocalAgentHeartbeat("session-1");

    const connection = await repository.findConnectionBySessionId("session-1");
    const device = await repository.findDeviceById("user-1", result.device.id);
    expect(connection?.status).to.equal("connected");
    expect(connection?.lastHeartbeatAt).to.be.instanceOf(Date);
    expect(device?.status).to.equal("online");
    expect(device?.lastSeenAt).to.be.instanceOf(Date);
  });

  it("does not revive revoked devices from heartbeat", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    await service.revokeDevice("user-1", result.device.id);

    await service.markLocalAgentHeartbeat("session-1");

    const connection = await repository.findConnectionBySessionId("session-1");
    const device = await repository.findDeviceById("user-1", result.device.id);
    expect(connection?.status).to.equal("revoked");
    expect(device?.status).to.equal("revoked");
  });

  it("marks stale connected local-agent connections offline", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    const staleHeartbeat = new Date(Date.now() - 120_000);
    await repository.updateConnectionBySessionId("session-1", {
      lastHeartbeatAt: staleHeartbeat,
      updatedAt: staleHeartbeat,
    });

    const count = await service.markStaleConnectionsOffline(new Date(Date.now() - 90_000));

    const connection = await repository.findConnectionBySessionId("session-1");
    const device = await repository.findDeviceById("user-1", result.device.id);
    expect(count).to.equal(1);
    expect(connection?.status).to.equal("disconnected");
    expect(connection?.disconnectedAt).to.be.instanceOf(Date);
    expect(device?.status).to.equal("offline");
    expect(device?.lastSeenAt?.getTime()).to.equal(staleHeartbeat.getTime());
  });

  it("preserves runtime capability health when a stale final session is swept", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedActions: ["arduino_led_set_state"],
        actionAvailability: [{
          action: "arduino_led_set_state",
          status: "available",
          componentId: "arduino-uno-usb-0",
          updatedAt: "2026-07-10T12:00:00.000Z",
        }],
        components: [{
          id: "arduino-uno-usb-0",
          type: "arduino",
          label: "Arduino UNO USB",
          role: "io-coprocessor",
          connection: "usb-serial",
          status: "online",
          lastSeenAt: "2026-07-10T12:00:00.000Z",
        }],
      },
    });
    const staleHeartbeat = new Date(Date.now() - 120_000);
    await repository.updateConnectionBySessionId("session-1", {
      lastHeartbeatAt: staleHeartbeat,
      updatedAt: staleHeartbeat,
    });

    await service.markStaleConnectionsOffline(new Date(Date.now() - 90_000));

    const device = await repository.findDeviceById("user-1", result.device.id);
    expect(device?.status).to.equal("offline");
    expect(device?.components?.[0]).to.deep.include({
      id: "arduino-uno-usb-0",
      status: "online",
    });
    expect(device?.actionAvailability?.[0]).to.deep.include({
      action: "arduino_led_set_state",
      status: "available",
    });
  });

  it("keeps a device online when one of multiple connected sessions disconnects", async () => {
    const { repository, service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      deviceId: first.device.id,
      hello: { deviceName: "DESKTOP" },
    });

    await service.markConnectionDisconnected("session-1");

    const firstConnection = await repository.findConnectionBySessionId("session-1");
    const secondConnection = await repository.findConnectionBySessionId("session-2");
    const device = await repository.findDeviceById("user-1", first.device.id);
    expect(firstConnection?.status).to.equal("disconnected");
    expect(secondConnection?.status).to.equal("connected");
    expect(device?.status).to.equal("online");
  });

  it("marks a device offline when its final connected session disconnects", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });

    await service.markConnectionDisconnected("session-1");

    const connection = await repository.findConnectionBySessionId("session-1");
    const device = await repository.findDeviceById("user-1", result.device.id);
    expect(connection?.status).to.equal("disconnected");
    expect(device?.status).to.equal("offline");
  });

  it("preserves runtime capability health when the final connected session disconnects", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedActions: ["arduino_led_set_state"],
        actionAvailability: [{
          action: "arduino_led_set_state",
          status: "available",
          componentId: "arduino-uno-usb-0",
          updatedAt: "2026-07-10T12:00:00.000Z",
        }],
        components: [{
          id: "arduino-uno-usb-0",
          type: "arduino",
          label: "Arduino UNO USB",
          role: "io-coprocessor",
          connection: "usb-serial",
          status: "online",
          lastSeenAt: "2026-07-10T12:00:00.000Z",
        }],
      },
    });

    await service.markConnectionDisconnected("session-1");

    const device = await repository.findDeviceById("user-1", result.device.id);
    expect(device?.status).to.equal("offline");
    expect(device?.components?.[0].status).to.equal("online");
    expect(device?.actionAvailability?.[0]).to.deep.include({
      action: "arduino_led_set_state",
      status: "available",
    });
  });

  it("keeps revoked devices revoked when a revoked session disconnects", async () => {
    const { repository, service } = createService();
    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "DESKTOP" },
    });
    await service.revokeDevice("user-1", result.device.id);

    await service.markConnectionDisconnected("session-1");

    const connection = await repository.findConnectionBySessionId("session-1");
    const device = await repository.findDeviceById("user-1", result.device.id);
    expect(connection?.status).to.equal("revoked");
    expect(device?.status).to.equal("revoked");
  });

  it("creates an enrollment with only a hashed user code stored", async () => {
    const { repository, service } = createService();

    const result = await service.createEnrollment("user-1", {
      label: "Workbench Pi",
      deviceKind: "raspberry_pi",
      expiresInMinutes: 5,
    });

    expect(result.userCode).to.match(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(result.enrollment.userId).to.equal("user-1");
    expect(result.enrollment.requestedLabel).to.equal("Workbench Pi");
    expect(result.enrollment.userCodeHash).to.not.equal(result.userCode);
    expect(result.enrollment.userCodeLookupHash).to.match(/^[a-f0-9]{64}$/);
    expect(result.enrollment.redeemAttemptCount).to.equal(0);
    expect([...repository.enrollments.values()][0].userCodeHash).to.not.contain(result.userCode);
    expect([...repository.enrollments.values()][0].userCodeLookupHash).to.not.contain(result.userCode.replace("-", ""));
  });

  it("redeems an enrollment once and stores only a hashed device key", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", {
      label: "Workbench Pi",
      deviceKind: "raspberry_pi",
    });

    const redeemed = await service.redeemEnrollment({
      code: enrollment.userCode,
      deviceName: "pi-01",
      platform: "linux",
      client: { kind: "pi-actuator", version: "1.0.0" },
    });

    expect(redeemed.device.id).to.equal(redeemed.credential.deviceId);
    expect(redeemed.device.label).to.equal("Workbench Pi");
    expect(redeemed.device.deviceName).to.equal("pi-01");
    expect(redeemed.deviceKey).to.match(/^gdk_[a-f0-9]{8}_.+/);
    expect(redeemed.credential.keyPrefix).to.match(/^gdk_[a-f0-9]{8}$/);
    expect(redeemed.credential.keyHash).to.not.equal(redeemed.deviceKey);
    expect([...repository.enrollments.values()][0].status).to.equal("consumed");

    await expect(service.redeemEnrollment({ code: enrollment.userCode })).to.be.rejectedWith(/Invalid or expired/);
  });

  it("keeps an explicitly enrolled device name when the runtime redeems with a generic default", async () => {
    const { service } = createService();
    const enrollment = await service.createEnrollment("user-1", {
      label: "Raspberry Pi hardware Trixie",
      deviceName: "pi-trixie",
      deviceKind: "raspberry_pi",
    });

    const redeemed = await service.redeemEnrollment({
      code: enrollment.userCode,
      deviceName: "Raspberry Pi hardware",
      platform: "linux",
    });

    expect(redeemed.device.label).to.equal("Raspberry Pi hardware Trixie");
    expect(redeemed.device.deviceName).to.equal("pi-trixie");
  });

  it("expires enrollment codes with a generic failure", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    await repository.updateEnrollment(enrollment.enrollment.id, {
      expiresAt: new Date(Date.now() - 1000),
    });

    await expect(service.redeemEnrollment({ code: enrollment.userCode })).to.be.rejectedWith(/Invalid or expired/);

    const storedEnrollment = repository.enrollments.get(enrollment.enrollment.id);
    expect(storedEnrollment?.status).to.equal("expired");
    expect(storedEnrollment?.redeemAttemptCount).to.equal(1);
  });

  it("locks enrollment codes after repeated invalid verification attempts", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    await repository.updateEnrollment(enrollment.enrollment.id, {
      userCodeHash: "stale-bcrypt-hash",
      redeemAttemptCount: 4,
    });

    await expect(service.redeemEnrollment({ code: enrollment.userCode })).to.be.rejectedWith(/Invalid or expired/);

    const storedEnrollment = repository.enrollments.get(enrollment.enrollment.id);
    expect(storedEnrollment?.redeemAttemptCount).to.equal(5);
    expect(storedEnrollment?.lockedAt).to.be.instanceOf(Date);
  });

  it("authenticates active device keys and updates lastUsedAt", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });

    const principal = await service.authenticateDeviceKey(redeemed.deviceKey);

    expect(principal).to.deep.include({
      userId: "user-1",
      deviceId: redeemed.device.id,
      keyPrefix: redeemed.credential.keyPrefix,
    });
    const storedCredential = repository.credentials.get(redeemed.credential.id);
    expect(storedCredential?.lastUsedAt).to.be.instanceOf(Date);
  });

  it("marks stale embedded HTTP check-in sessions offline", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", {
      label: "Standalone Arduino",
      deviceKind: "arduino_uno_r4_wifi",
      runtimeKind: "embedded_http",
    });
    const redeemed = await service.redeemEnrollment({
      code: enrollment.userCode,
      deviceName: "Arduino UNO R4 WiFi",
      platform: "arduino",
      client: { kind: "embedded-http", version: "0.1.0" },
    });
    const session = await service.createEmbeddedDeviceSessionWithDeviceKey(redeemed.deviceKey, {
      firmwareVersion: "0.1.0",
      device: {
        deviceName: "Arduino",
        deviceKind: "arduino",
        platform: "arduino",
      },
      supportedActions: ["led_set_state"],
      actionDescriptors: [{
        action: "led_set_state",
        capability: "led",
        capabilityLabel: "LED",
        label: "Set LED",
        kind: "actuator",
        parameters: [{ name: "on", label: "On", type: "boolean", required: true }],
      }],
    });
    const connection = await repository.findConnectionBySessionId(session.sessionId);
    expect(connection?.runtimeKind).to.equal("embedded_http");

    const staleHeartbeat = new Date(Date.now() - 120_000);
    await repository.updateConnectionBySessionId(session.sessionId, {
      lastHeartbeatAt: staleHeartbeat,
      updatedAt: staleHeartbeat,
    });

    const count = await service.markStaleConnectionsOffline(new Date(Date.now() - 90_000));

    const updatedConnection = await repository.findConnectionBySessionId(session.sessionId);
    const device = await repository.findDeviceById("user-1", redeemed.device.id);
    expect(count).to.equal(1);
    expect(updatedConnection?.status).to.equal("disconnected");
    expect(updatedConnection?.disconnectedAt).to.be.instanceOf(Date);
    expect(device?.status).to.equal("offline");
    expect(device?.lastSeenAt?.getTime()).to.equal(staleHeartbeat.getTime());
  });

  it("uploads connected-device media with an active device key", async () => {
    const { service, mediaAppService } = createService();
    mediaAppService.ingestConnectedDeviceMedia.resolves({
      mediaId: "media-1",
      media: { id: "media-1", origin: "connected_device" },
      mimeType: "image/jpeg",
      fileSize: 4,
    });
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });

    const result = await service.uploadDeviceMediaWithDeviceKey(redeemed.deviceKey, {
      buffer: Buffer.from([1, 2, 3, 4]),
      mimeType: "image/jpeg",
      fileSize: 4,
      source: "rpicam-still",
      eventType: "sensor.camera.snapshot",
      reason: "motion",
      metadata: { width: 1280, height: 720 },
    });

    expect(result.mediaId).to.equal("media-1");
    expect(mediaAppService.ingestConnectedDeviceMedia.calledOnce).to.equal(true);
    expect(mediaAppService.ingestConnectedDeviceMedia.firstCall.args[0]).to.deep.include({
      userId: "user-1",
      deviceId: redeemed.device.id,
      mimeType: "image/jpeg",
      fileSize: 4,
      source: "rpicam-still",
      eventType: "sensor.camera.snapshot",
      reason: "motion",
    });
  });

  it("rejects unsupported and oversized connected-device media uploads", async () => {
    const { service, configService, mediaAppService } = createService();
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });

    await expect(service.uploadDeviceMediaWithDeviceKey(redeemed.deviceKey, {
      buffer: Buffer.from([1, 2, 3, 4]),
      mimeType: "image/gif",
      fileSize: 4,
    })).to.be.rejectedWith(/not supported/);

    configService.getOptionalNumber.withArgs("connectedDevices.media.maxImageBytes").returns(3);
    await expect(service.uploadDeviceMediaWithDeviceKey(redeemed.deviceKey, {
      buffer: Buffer.from([1, 2, 3, 4]),
      mimeType: "image/jpeg",
      fileSize: 4,
    })).to.be.rejectedWith(/too large/);

    expect(mediaAppService.ingestConnectedDeviceMedia.called).to.equal(false);
  });

  it("rejects revoked devices and credentials during device-key authentication", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });

    await repository.updateCredential(redeemed.credential.id, { revokedAt: new Date() });
    await expect(service.authenticateDeviceKey(redeemed.deviceKey)).to.be.rejectedWith(/not active/);

    const secondEnrollment = await service.createEnrollment("user-1", { label: "Workbench Pi 2" });
    const second = await service.redeemEnrollment({ code: secondEnrollment.userCode });
    await service.revokeDevice("user-1", second.device.id);

    await expect(service.authenticateDeviceKey(second.deviceKey)).to.be.rejectedWith(/not active/);
  });

  it("rotates a device credential for the owning user and rejects the old key for new sessions", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });

    const rotated = await service.rotateDeviceCredential("user-1", redeemed.device.id);

    expect(rotated.deviceKey).to.match(new RegExp(`^${rotated.credential.keyPrefix}_.+`));
    expect(rotated.credential.deviceId).to.equal(redeemed.device.id);
    expect(rotated.credential.keyHash).to.not.equal(rotated.deviceKey);
    expect(repository.credentials.get(redeemed.credential.id)?.revokedAt).to.be.instanceOf(Date);
    await expect(service.authenticateDeviceKey(redeemed.deviceKey)).to.be.rejectedWith(/not active/);

    const principal = await service.authenticateDeviceKey(rotated.deviceKey);
    expect(principal.deviceId).to.equal(redeemed.device.id);
  });

  it("rotates a device credential using the current device key without printing or storing the raw key hash", async () => {
    const { repository, service } = createService();
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });

    const rotated = await service.rotateDeviceCredentialWithDeviceKey(redeemed.deviceKey);

    expect(rotated.credential.userId).to.equal("user-1");
    expect(rotated.credential.deviceId).to.equal(redeemed.device.id);
    expect(rotated.credential.keyHash).to.not.equal(rotated.deviceKey);
    expect(repository.credentials.get(redeemed.credential.id)?.revokedAt).to.be.instanceOf(Date);
    await expect(service.rotateDeviceCredentialWithDeviceKey(redeemed.deviceKey)).to.be.rejectedWith(/not active/);
  });

  it("keeps the active MQTT credential valid until the replacement registers and activates", async () => {
    const provision = sinon.stub();
    provision.onFirstCall().resolves({
      brokerCredentialId: "broker-old:role-old",
      brokerUrl: "mqtt://127.0.0.1:1883",
      clientId: "device-old",
      username: "broker-old",
      password: "old-secret",
      topicRoot: "gaia/v1",
      protocolVersion: 5,
    });
    provision.onSecondCall().resolves({
      brokerCredentialId: "broker-new:role-new",
      brokerUrl: "mqtt://127.0.0.1:1883",
      clientId: "device-new",
      username: "broker-new",
      password: "new-secret",
      topicRoot: "gaia/v1",
      protocolVersion: 5,
    });
    const revoke = sinon.stub().resolves();
    const { repository, service } = createService({
      prepareGateway: async () => undefined,
      provision,
      revoke,
    });
    const enrollment = await service.createEnrollment("user-1", {
      label: "Workbench Pi MQTT",
      transport: "mqtt",
    });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });

    const rotated = await service.rotateDeviceCredential("user-1", redeemed.device.id);
    expect(rotated.mqtt?.clientId).to.equal("device-new");
    expect(rotated.credential.activationStatus).to.equal("pending");
    expect(repository.credentials.get(redeemed.credential.id)?.revokedAt).to.be.undefined;
    expect((await service.authenticateDeviceKey(redeemed.deviceKey)).deviceId).to.equal(redeemed.device.id);

    await expect(service.authenticateDeviceKey(rotated.deviceKey)).to.be.rejectedWith(/connect before activation/);
    await expect(service.activateMqttCredential(rotated.deviceKey, "10000000-0000-4000-8000-000000000001"))
      .to.be.rejectedWith(/registered broker session/);
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "10000000-0000-4000-8000-000000000001",
      deviceId: redeemed.device.id,
      hello: {
        deviceName: "Workbench Pi MQTT",
        deviceKind: "raspberry_pi",
        transport: "mqtt",
        supportedActions: [],
        supportedEvents: [],
      },
    });
    expect((await service.activateMqttCredential(
      rotated.deviceKey,
      "10000000-0000-4000-8000-000000000001",
    )).deviceId).to.equal(redeemed.device.id);
    expect(repository.credentials.get(rotated.credential.id)?.activationStatus).to.equal("active");
    expect(repository.credentials.get(redeemed.credential.id)?.revokedAt).to.be.instanceOf(Date);
    expect(revoke.calledWith("broker-old:role-old")).to.equal(true);
    const activeConnections = await repository.listActiveConnectionsForDevice("user-1", redeemed.device.id);
    expect(activeConnections.map(connection => connection.sessionId)).to.deep.equal([
      "10000000-0000-4000-8000-000000000001",
    ]);
    await expect(service.authenticateDeviceKey(redeemed.deviceKey)).to.be.rejectedWith(/not active/);
  });

  it("rejects credential rotation for revoked devices", async () => {
    const { service } = createService();
    const enrollment = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    const redeemed = await service.redeemEnrollment({ code: enrollment.userCode });
    await service.revokeDevice("user-1", redeemed.device.id);

    await expect(service.rotateDeviceCredential("user-1", redeemed.device.id)).to.be.rejectedWith(/revoked/);
    await expect(service.rotateDeviceCredentialWithDeviceKey(redeemed.deviceKey)).to.be.rejectedWith(/not active/);
  });

  it("lists and revokes pending enrollments without exposing raw codes", async () => {
    const { repository, service } = createService();
    const first = await service.createEnrollment("user-1", { label: "Old Pi" });
    const second = await service.createEnrollment("user-1", { label: "Workbench Pi" });

    const enrollments = await service.listEnrollments("user-1", { limit: 10 });
    expect(enrollments.map(enrollment => enrollment.id)).to.include.members([
      first.enrollment.id,
      second.enrollment.id,
    ]);
    expect(enrollments.some(enrollment => enrollment.userCodeHash.includes(first.userCode))).to.equal(false);

    const revoked = await service.revokeEnrollment("user-1", second.enrollment.id);
    expect(revoked.status).to.equal("revoked");
    expect(repository.enrollments.get(second.enrollment.id)?.revokedAt).to.be.instanceOf(Date);
    await expect(service.redeemEnrollment({ code: second.userCode })).to.be.rejectedWith(/Invalid or expired/);
  });

  it("does not overwrite an enrollment consumed by a concurrent redemption", async () => {
    const { repository, service } = createService();
    const created = await service.createEnrollment("user-1", { label: "Workbench Pi" });
    const claimStub = sinon.stub(repository, "claimPendingEnrollment").callsFake(async enrollmentId => {
      const current = repository.enrollments.get(enrollmentId)!;
      repository.enrollments.set(enrollmentId, {
        ...current,
        status: "consumed",
        consumedAt: new Date(),
        updatedAt: new Date(),
      });
      return null;
    });
    try {
      const authoritative = await service.revokeEnrollment("user-1", created.enrollment.id);

      expect(authoritative.status).to.equal("consumed");
      expect(repository.enrollments.get(created.enrollment.id)?.status).to.equal("consumed");
    } finally {
      claimStub.restore();
    }
  });

  it("stores supported actions from local-agent hello", async () => {
    const { service } = createService();

    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedActions: ["servo_set_angle", "lights_turn_on", "lights_turn_on"],
        actionDescriptors: [
          {
            action: "servo_set_angle",
            capability: "servo",
            capabilityLabel: "Servo",
            label: "Set angle",
            kind: "actuator",
            parameters: [
              {
                name: "angle",
                label: "Angle",
                type: "integer",
                required: true,
                min: 0,
                max: 180,
                step: 1,
                defaultValue: 90,
              },
            ],
          },
          {
            action: "lights_turn_on",
            capability: "lights",
            capabilityLabel: "Lights",
            label: "Turn on",
            kind: "actuator",
          },
          {
            action: "unsupported_action",
            capability: "custom",
            capabilityLabel: "Custom",
            label: "Unsupported",
            kind: "actuator",
          },
        ],
      },
    });

    expect(result.device.supportedActions).to.deep.equal(["lights_turn_on", "servo_set_angle"]);
    expect(result.connection.supportedActions).to.deep.equal(["lights_turn_on", "servo_set_angle"]);
    expect(result.device.actionDescriptors).to.deep.equal([
      {
        action: "lights_turn_on",
        capability: "lights",
        capabilityLabel: "Lights",
        label: "Turn on",
        kind: "actuator",
      },
      {
        action: "servo_set_angle",
        capability: "servo",
        capabilityLabel: "Servo",
        label: "Set angle",
        kind: "actuator",
        parameters: [
          {
            name: "angle",
            label: "Angle",
            type: "integer",
            required: true,
            min: 0,
            max: 180,
            step: 1,
            defaultValue: 90,
          },
        ],
      },
    ]);
    expect(result.connection.actionDescriptors).to.deep.equal(result.device.actionDescriptors);
  });

  it("uses ordinal order for advertised IDs and the first 100 default actions on reconnect", async () => {
    const { service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "Workbench Pi" },
    });
    await service.markConnectionDisconnected("session-1");
    const actions = Array.from({ length: 100 }, (_, i) => `action_${String(i).padStart(2, "0")}`);
    const { device } = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      deviceId: first.device.id,
      hello: {
        deviceName: "Workbench Pi",
        supportedActions: [...actions, "Z_reset", " Z_reset "],
        supportedEvents: ["button.press", "Z.ready", " button.press "],
      },
    });

    expect(device.supportedActions).to.deep.equal(["Z_reset", ...actions]);
    expect(device.supportedEvents).to.deep.equal(["Z.ready", "button.press"]);
    expect(device.actionAvailability?.map(entry => entry.action)).to.deep.equal(["Z_reset", ...actions.slice(0, 99)]);
  });

  it("stores supported events from local-agent hello", async () => {
    const { service } = createService();

    const result = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["sensor.temperature.reading", "sensor.temperature.reading"],
        eventDescriptors: [
          {
            event: "sensor.temperature.reading",
            capability: "temperature",
            capabilityLabel: "Temperature",
            label: "Temperature reading",
          },
          {
            event: "unsupported.event",
            capability: "debug",
            capabilityLabel: "Debug",
            label: "Unsupported",
          },
        ],
      },
    });

    expect(result.device.supportedEvents).to.deep.equal(["sensor.temperature.reading"]);
    expect(result.connection.supportedEvents).to.deep.equal(["sensor.temperature.reading"]);
    expect(result.device.eventDescriptors).to.deep.equal([
      {
        event: "sensor.temperature.reading",
        capability: "temperature",
        capabilityLabel: "Temperature",
        label: "Temperature reading",
      },
    ]);
    expect(result.connection.eventDescriptors).to.deep.equal(result.device.eventDescriptors);
  });

  it("records advertised device events for the active connection", async () => {
    const {
      repository,
      service,
      eventEvaluationWorker,
      eventWatcherService,
    } = createService();
    const registered = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["sensor.temperature.reading"],
      },
    });

    const event = await service.recordDeviceEvent({
      userId: "user-1",
      sessionId: "session-1",
      eventType: "sensor.temperature.reading",
      payload: { celsius: 22.4 },
      occurredAt: "2026-06-08T12:00:00.000Z",
    });

    expect(event).to.deep.include({
      userId: "user-1",
      deviceId: registered.device.id,
      connectionId: registered.connection.id,
      sessionId: "session-1",
      eventType: "sensor.temperature.reading",
      payload: { celsius: 22.4 },
      severity: "info",
    });
    expect(repository.events.size).to.equal(1);
    sinon.assert.notCalled(eventWatcherService.evaluateEvent);

    await eventEvaluationWorker.processEvent(event!.id, "standalone-worker", 60_000);
    sinon.assert.calledOnceWithExactly(eventWatcherService.evaluateEvent, event, sinon.match.instanceOf(AbortSignal));

    const events = await service.listEvents("user-1", registered.device.id, { eventType: "sensor.temperature.reading" });
    expect(events.map(deviceEvent => deviceEvent.id)).to.deep.equal([event?.id]);

    const userEvents = await service.listUserEvents("user-1", { eventType: "sensor.temperature.reading" });
    expect(userEvents.map(deviceEvent => deviceEvent.id)).to.deep.equal([event?.id]);
  });

  it("deduplicates a retried durable event before creating another evaluation", async () => {
    const { repository, service } = createService();
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["sensor.motion.detected"],
        eventDescriptors: [{
          event: "sensor.motion.detected",
          capability: "motion",
          capabilityLabel: "Motion",
          label: "Motion detected",
          delivery: { mode: "durable_event", maximumAgeMs: 120_000 },
        }],
      },
    });
    const occurredAt = new Date().toISOString();
    const input = {
      userId: "user-1",
      sessionId: "session-1",
      eventType: "sensor.motion.detected",
      payload: { active: true },
      occurredAt,
      sourceEventId: "event-1",
      deliveryMode: "durable_event" as const,
      ingressTransport: "local_agent_websocket" as const,
    };

    expect(await service.ingestDeviceEvent(input)).to.deep.include({ status: "accepted" });
    expect(await service.ingestDeviceEvent(input)).to.deep.include({ status: "duplicate" });
    expect(repository.events.size).to.equal(1);
    expect(repository.eventEvaluations.size).to.equal(1);
  });

  it("reports an expired device delivery as metadata without admitting its payload to native rules", async () => {
    const { repository, service, watcherIntake } = createService();
    const registered = await service.registerLocalAgentConnection({
      userId: "user-1", sessionId: "session-1",
      hello: {
        deviceName: "Pi", supportedEvents: ["sensor.temperature.reading"],
        eventDescriptors: [{
          event: "sensor.temperature.reading", capability: "temperature", capabilityLabel: "Sensor",
          label: "Temperature", delivery: { mode: "latest_state", maximumAgeMs: 1000 },
        }],
      },
    });
    const input = {
      userId: "user-1", sessionId: "session-1", eventType: "sensor.temperature.reading",
      sourceEventId: "delayed-1", streamKey: "bench", occurredAt: new Date(Date.now() - 10_000).toISOString(),
      deliveryMode: "latest_state" as const, ingressTransport: "local_agent_websocket" as const, payload: { celsius: 90 },
    };

    expect(await service.ingestDeviceEvent(input)).to.deep.equal({ status: "expired" });
    expect(await service.ingestDeviceEvent(input)).to.deep.equal({ status: "expired" });
    const first = watcherIntake.ingestEvent.firstCall.args[0];
    expect(first).to.include({ deviceId: registered.device.id, streamKey: "bench", sourceEventId: "delayed-1", payload: undefined });
    expect(watcherIntake.ingestEvent.secondCall.args[0].id).to.equal(first.id);
    expect(repository.events.size).to.equal(0);
    expect(repository.eventEvaluations.size).to.equal(0);

    expect(await service.ingestDeviceEvent({ ...input, userId: "other" })).to.deep.equal({ status: "rejected" });
    sinon.assert.calledTwice(watcherIntake.ingestEvent);
  });

  it("rejects malformed and excessively future event timestamps", async () => {
    const { service } = createService();
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["sensor.temperature.reading"],
      },
    });

    await expect(service.recordDeviceEvent({
      userId: "user-1",
      sessionId: "session-1",
      eventType: "sensor.temperature.reading",
      occurredAt: "not-a-timestamp",
    })).to.be.rejectedWith(/timestamp is invalid/);
    await expect(service.recordDeviceEvent({
      userId: "user-1",
      sessionId: "session-1",
      eventType: "sensor.temperature.reading",
      occurredAt: new Date(Date.now() + 31_000).toISOString(),
    })).to.be.rejectedWith(/too far in the future/);
  });

  it("returns after durable ingestion without waiting for rule side effects", async () => {
    const {
      service,
      eventEvaluationWorker,
      eventWatcherService,
    } = createService();
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["sensor.temperature.reading"],
      },
    });
    let releaseEvaluation: (() => void) | undefined;
    eventWatcherService.evaluateEvent.returns(new Promise<void>(resolve => {
      releaseEvaluation = resolve;
    }));

    const event = await service.recordDeviceEvent({
      userId: "user-1",
      sessionId: "session-1",
      eventType: "sensor.temperature.reading",
      payload: { celsius: 22.4 },
    });

    expect(event).to.not.be.undefined;
    sinon.assert.notCalled(eventWatcherService.evaluateEvent);

    const evaluation = eventEvaluationWorker.processEvent(
      event!.id,
      "standalone-worker",
      60_000,
    );
    await new Promise<void>(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(eventWatcherService.evaluateEvent);
    releaseEvaluation?.();
    await evaluation;
  });

  it("rejects oversized device event payloads using the configured payload limit", async () => {
    const { service, configService } = createService();
    configService.getOptionalNumber.withArgs("connectedDevices.events.maxPayloadBytes").returns(24);
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["sensor.temperature.reading"],
      },
    });

    await expect(service.recordDeviceEvent({
      userId: "user-1",
      sessionId: "session-1",
      eventType: "sensor.temperature.reading",
      payload: { value: "this payload is intentionally too large" },
    })).to.be.rejectedWith(/payload is too large/);
  });

  it("rejects unadvertised device events when supported events are known", async () => {
    const { service } = createService();
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["sensor.temperature.reading"],
      },
    });

    await expect(service.recordDeviceEvent({
      userId: "user-1",
      sessionId: "session-1",
      eventType: "button.pressed",
    })).to.be.rejectedWith(/not advertised/);
  });

  it("clears stale descriptors when a reconnect does not advertise descriptors", async () => {
    const { service } = createService();

    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedActions: ["lights_turn_on"],
        actionDescriptors: [
          {
            action: "lights_turn_on",
            capability: "lights",
            capabilityLabel: "Lights",
            label: "Turn on",
            kind: "actuator",
          },
        ],
      },
    });

    const second = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      deviceId: first.device.id,
      hello: {
        deviceName: "Workbench Pi",
        supportedActions: ["custom_ping"],
      },
    });

    expect(second.device.supportedActions).to.deep.equal(["custom_ping"]);
    expect(second.device.actionDescriptors).to.be.undefined;
    expect(second.connection.actionDescriptors).to.be.undefined;
  });

  it("derives device health from latest connection and recent events", async () => {
    const { service } = createService();
    const first = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["device.health.warning"],
      },
    });
    await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-2",
      deviceId: first.device.id,
      hello: {
        deviceName: "Workbench Pi",
        supportedEvents: ["device.health.warning"],
      },
    });
    const issue = await service.recordDeviceEvent({
      userId: "user-1",
      sessionId: "session-2",
      eventType: "device.health.warning",
      severity: "warn",
      payload: { message: "temperature drifting high" },
    });

    const devices = await service.listDevices("user-1");
    const device = devices.find(item => item.id === first.device.id);

    expect(device?.health?.status).to.equal("online");
    expect(device?.health?.activeConnectionCount).to.equal(2);
    expect(device?.health?.recentReconnectCount).to.equal(2);
    expect(device?.health?.lastEventAt?.getTime()).to.equal(issue?.receivedAt.getTime());
    expect(device?.health?.lastIssue?.eventType).to.equal("device.health.warning");
  });

  it("prunes old events and trims per-device overflow", async () => {
    const { repository, service } = createService();
    const registered = await service.registerLocalAgentConnection({
      userId: "user-1",
      sessionId: "session-1",
      hello: { deviceName: "Workbench Pi" },
    });
    const now = new Date("2026-06-22T12:00:00.000Z");
    const events: ConnectedDeviceEvent[] = [
      {
        id: "old-event",
        userId: "user-1",
        deviceId: registered.device.id,
        sessionId: "session-1",
        eventType: "sensor.temperature.reading",
        ingressTransport: "local_agent_websocket",
        severity: "info",
        occurredAt: new Date("2026-05-01T12:00:00.000Z"),
        receivedAt: new Date("2026-05-01T12:00:00.000Z"),
      },
      {
        id: "new-event-1",
        userId: "user-1",
        deviceId: registered.device.id,
        sessionId: "session-1",
        eventType: "sensor.temperature.reading",
        ingressTransport: "local_agent_websocket",
        severity: "info",
        occurredAt: new Date("2026-06-21T12:00:00.000Z"),
        receivedAt: new Date("2026-06-21T12:00:00.000Z"),
      },
      {
        id: "new-event-2",
        userId: "user-1",
        deviceId: registered.device.id,
        sessionId: "session-1",
        eventType: "sensor.temperature.reading",
        ingressTransport: "local_agent_websocket",
        severity: "info",
        occurredAt: now,
        receivedAt: now,
      },
    ];
    for (const event of events) {
      await repository.createEvent(event);
    }

    const result = await service.pruneEvents({
      olderThan: new Date("2026-06-01T00:00:00.000Z"),
      maxEventsPerDevice: 1,
      batchSize: 10,
      maxBatches: 10,
    });

    expect(result.deletedOldEvents).to.equal(1);
    expect(result.deletedOverflowEvents).to.equal(1);
    expect([...repository.events.keys()]).to.deep.equal(["new-event-2"]);
  });
});
