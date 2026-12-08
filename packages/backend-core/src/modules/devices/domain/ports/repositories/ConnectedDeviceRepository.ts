import { ConnectedDevice, ConnectedDeviceActionAudit, ConnectedDeviceCommandHistoryItem, ConnectedDeviceConnection, ConnectedDeviceCredential, ConnectedDeviceCommand, ConnectedDeviceEnrollment, ConnectedDeviceEvent, ConnectedDeviceEventDeliveryHealth, ConnectedDeviceEventWatcher, ConnectedDeviceEventWatcherEffectExecution, ConnectedDeviceEventWatcherExecution, ConnectedDeviceTransport } from "../../entities/ConnectedDevice.js";

export interface ConnectedDeviceEventRetentionResult {
  deletedOldEvents: number;
  deletedOverflowEvents: number;
}

export interface ConnectedDeviceEventIngestionResult {
  status: "accepted" | "duplicate" | "conflict";
  event?: ConnectedDeviceEvent;
}

export interface ConnectedDeviceEventEvaluationClaim {
  leaseToken: string;
  items: Array<{
    event: ConnectedDeviceEvent;
    attempts: number;
  }>;
}

export interface ConnectedDeviceRepository {
  createDevice(device: ConnectedDevice): Promise<ConnectedDevice>;
  updateDevice(deviceId: string, userId: string, changes: Partial<ConnectedDevice>): Promise<ConnectedDevice | null>;
  deleteDevice(deviceId: string, userId: string): Promise<boolean>;
  findDeviceById(userId: string, deviceId: string): Promise<ConnectedDevice | null>;
  findDeviceByGlobalId(deviceId: string): Promise<ConnectedDevice | null>;
  listDevices(userId: string): Promise<ConnectedDevice[]>;

  createConnection(connection: ConnectedDeviceConnection): Promise<ConnectedDeviceConnection>;
  activateLocalAgentConnection(connection: ConnectedDeviceConnection): Promise<ConnectedDeviceConnection | null>;
  touchLocalAgentConnection(sessionId: string, ownerGeneration: number, heartbeatAt: Date, eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth): Promise<boolean>;
  disconnectLocalAgentConnection(sessionId: string, ownerGeneration: number, disconnectedAt: Date): Promise<boolean>;
  deleteConnectionBySessionId(sessionId: string): Promise<void>;
  updateConnectionBySessionId(sessionId: string, changes: Partial<ConnectedDeviceConnection>): Promise<ConnectedDeviceConnection | null>;
  findConnectionBySessionId(sessionId: string): Promise<ConnectedDeviceConnection | null>;
  listConnectionsForUser(userId: string): Promise<ConnectedDeviceConnection[]>;
  listStaleConnectedConnections(cutoff: Date): Promise<ConnectedDeviceConnection[]>;
  markStaleConnectedConnectionsDisconnected(
    cutoff: Date,
    disconnectedAt: Date,
  ): Promise<ConnectedDeviceConnection[]>;
  tryAcquireLivenessSweepLease(input: {
    ownerId: string;
    now: Date;
    expiresAt: Date;
  }): Promise<boolean>;
  releaseLivenessSweepLease(ownerId: string): Promise<void>;
  listConnections(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]>;
  listConnectedConnectionsForUser(userId: string): Promise<ConnectedDeviceConnection[]>;
  listLatestConnectionsForDevices(userId: string, deviceIds: string[]): Promise<Map<string, ConnectedDeviceConnection>>;
  listActiveConnectionsForDevice(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]>;

  createCredential(credential: ConnectedDeviceCredential): Promise<ConnectedDeviceCredential>;
  updateCredential(credentialId: string, changes: Partial<ConnectedDeviceCredential>): Promise<ConnectedDeviceCredential | null>;
  touchCredentialLastUsedAt(credentialId: string, lastUsedAt: Date): Promise<boolean>;
  findCredentialByPrefix(keyPrefix: string): Promise<ConnectedDeviceCredential | null>;
  listActiveCredentialsForDevice(userId: string, deviceId: string): Promise<ConnectedDeviceCredential[]>;
  listMqttCredentialsNeedingBrokerRevocation(now: Date, limit: number): Promise<ConnectedDeviceCredential[]>;
  activateCredentialAndRevokeOthers(input: {
    credentialId: string;
    userId: string;
    deviceId: string;
    activatedAt: Date;
  }): Promise<{ credential: ConnectedDeviceCredential; revoked: ConnectedDeviceCredential[] } | null>;
  revokeActiveCredentialsForDevice(userId: string, deviceId: string, revokedAt: Date, exceptCredentialId?: string): Promise<number>;

  createEnrollment(enrollment: ConnectedDeviceEnrollment): Promise<ConnectedDeviceEnrollment>;
  consumeEnrollmentAndCreateDevice(input: {
    enrollmentId: string;
    consumedAt: Date;
    device: ConnectedDevice;
    credential: ConnectedDeviceCredential;
  }): Promise<{ enrollment: ConnectedDeviceEnrollment; device: ConnectedDevice; credential: ConnectedDeviceCredential } | null>;
  updateEnrollment(enrollmentId: string, changes: Partial<ConnectedDeviceEnrollment>): Promise<ConnectedDeviceEnrollment | null>;
  findEnrollmentById(userId: string, enrollmentId: string): Promise<ConnectedDeviceEnrollment | null>;
  findEnrollmentByLookupHash(userCodeLookupHash: string): Promise<ConnectedDeviceEnrollment | null>;
  claimPendingEnrollment(enrollmentId: string, changes: Partial<ConnectedDeviceEnrollment>): Promise<ConnectedDeviceEnrollment | null>;
  recordEnrollmentRedeemAttempt(input: {
    enrollmentId: string;
    attemptedAt: Date;
    maximumAttempts: number;
    status?: ConnectedDeviceEnrollment["status"];
  }): Promise<ConnectedDeviceEnrollment | null>;
  listEnrollments(userId: string, options?: { limit?: number; offset?: number; status?: string }): Promise<ConnectedDeviceEnrollment[]>;

  createAudit(audit: ConnectedDeviceActionAudit): Promise<ConnectedDeviceActionAudit>;
  updateAudit(auditId: string, changes: Partial<ConnectedDeviceActionAudit>): Promise<ConnectedDeviceActionAudit | null>;
  listAudit(userId: string, deviceId: string, options?: { limit?: number; offset?: number }): Promise<ConnectedDeviceActionAudit[]>;

  createEvent(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEvent>;
  createEventWithEvaluation(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEvent>;
  ingestEventWithEvaluation(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEventIngestionResult>;
  findEventById(eventId: string): Promise<ConnectedDeviceEvent | null>;
  findEventBySourceId(deviceId: string, sourceEventId: string): Promise<ConnectedDeviceEvent | null>;
  attachMediaToEvent(input: { deviceId: string; sourceEventId: string; mediaId: string; contentType: string; size: number }): Promise<ConnectedDeviceEvent | null>;
  claimEventEvaluations(input: {
    ownerId: string;
    limit: number;
    now: Date;
    leaseDurationMs: number;
  }): Promise<ConnectedDeviceEventEvaluationClaim>;
  claimEventEvaluationById(input: {
    eventId: string;
    ownerId: string;
    now: Date;
    leaseDurationMs: number;
  }): Promise<ConnectedDeviceEventEvaluationClaim>;
  renewEventEvaluationLease(
    eventIds: string[],
    leaseToken: string,
    leaseExpiresAt: Date,
  ): Promise<number>;
  completeEventEvaluations(
    eventIds: string[],
    leaseToken: string,
    completedAt: Date,
  ): Promise<number>;
  deferEventEvaluation(input: {
    eventId: string;
    leaseToken: string;
    nextAttemptAt: Date;
    sanitizedError: string;
  }): Promise<number>;
  listUserEvents(userId: string, options?: { limit?: number; offset?: number; eventType?: string; severity?: string; hasMedia?: boolean; from?: Date; to?: Date }): Promise<ConnectedDeviceEvent[]>;
  listEvents(userId: string, deviceId: string, options?: { limit?: number; offset?: number; eventType?: string; severity?: string; hasMedia?: boolean; from?: Date; to?: Date }): Promise<ConnectedDeviceEvent[]>;
  listLatestEventsForDevices(userId: string, deviceIds: string[], options?: { severities?: string[] }): Promise<Map<string, ConnectedDeviceEvent>>;
  countActiveConnectionsForDevices(userId: string, deviceIds: string[]): Promise<Map<string, number>>;
  countConnectionsSinceForDevices(userId: string, deviceIds: string[], since: Date): Promise<Map<string, number>>;
  pruneEvents(options: { olderThan?: Date; maxEventsPerDevice?: number; batchSize?: number; maxBatches?: number; abortSignal?: AbortSignal }): Promise<ConnectedDeviceEventRetentionResult>;

  createCommand(command: ConnectedDeviceCommand): Promise<ConnectedDeviceCommand>;
  findCommandById(commandId: string): Promise<ConnectedDeviceCommand | null>;
  listCommandHistory(userId: string, options?: { deviceId?: string; status?: string; statusGroup?: "attention"; action?: string; runtimeKind?: string; from?: Date; to?: Date; limit?: number; offset?: number }): Promise<ConnectedDeviceCommandHistoryItem[]>;
  leaseCommandsForDevice(input: { userId: string; deviceId: string; transport: ConnectedDeviceTransport; limit: number; leaseExpiresAt: Date; now: Date }): Promise<ConnectedDeviceCommand[]>;
  leaseCommandsForTransport(input: { transport: ConnectedDeviceTransport; limit: number; leaseExpiresAt: Date; now: Date }): Promise<ConnectedDeviceCommand[]>;
  markCommandReceived(input: { commandId: string; userId: string; deviceId: string; receivedAt: Date }): Promise<ConnectedDeviceCommand | null>;
  cancelCommand(input: { commandId: string; userId: string; deviceId: string; canceledAt: Date }): Promise<ConnectedDeviceCommand | null>;
  leaseCommandCancellationsForTransport(input: { transport: ConnectedDeviceTransport; limit: number; now: Date; leaseExpiresAt: Date }): Promise<ConnectedDeviceCommand[]>;
  markCommandCancellationDispatched(input: { commandId: string; dispatchedAt: Date }): Promise<boolean>;
  acknowledgeCommandCancellation(input: { commandId: string; userId: string; deviceId: string; commandHash: string; status: "applied" | "already_terminal" | "not_active"; acknowledgedAt: Date }): Promise<ConnectedDeviceCommand | null>;
  completeCommand(input: { commandId: string; userId: string; deviceId: string; status: "succeeded" | "failed" | "outcome_unknown"; resultPayload?: unknown; lastError?: string; completedAt: Date }): Promise<ConnectedDeviceCommand | null>;
  expireCommands(now: Date): Promise<number>;

  createEventWatcher(watcher: ConnectedDeviceEventWatcher): Promise<ConnectedDeviceEventWatcher>;
  updateEventWatcher(userId: string, watcherId: string, changes: Partial<ConnectedDeviceEventWatcher>): Promise<ConnectedDeviceEventWatcher | null>;
  deleteEventWatcher(userId: string, watcherId: string): Promise<boolean>;
  findEventWatcherById(userId: string, watcherId: string): Promise<ConnectedDeviceEventWatcher | null>;
  listEventWatcherExecutions(userId: string, watcherId: string, checkId?: string): Promise<ConnectedDeviceEventWatcherExecution[]>;
  listEventWatchers(userId: string, options?: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number }): Promise<ConnectedDeviceEventWatcher[]>;
  listEventWatchersForEvent(userId: string, eventType: string, deviceId: string): Promise<ConnectedDeviceEventWatcher[]>;
  createEventWatcherExecution(execution: ConnectedDeviceEventWatcherExecution): Promise<ConnectedDeviceEventWatcherExecution>;
  createOrGetEventWatcherExecution(execution: ConnectedDeviceEventWatcherExecution): Promise<ConnectedDeviceEventWatcherExecution>;
  reserveEventWatcherExecution(input: {
    watcher: ConnectedDeviceEventWatcher;
    execution: ConnectedDeviceEventWatcherExecution;
    admittedAt: Date;
  }): Promise<{ claimed: boolean; execution?: ConnectedDeviceEventWatcherExecution; reason?: "duplicate" | "cooldown" | "failure_backoff" | "hourly_limit" | "disabled" }>;
  updateEventWatcherExecution(executionId: string, changes: Partial<ConnectedDeviceEventWatcherExecution>): Promise<ConnectedDeviceEventWatcherExecution | null>;
  createEventWatcherEffectExecutions(executions: ConnectedDeviceEventWatcherEffectExecution[]): Promise<ConnectedDeviceEventWatcherEffectExecution[]>;
  claimEventWatcherEffectExecution(execution: ConnectedDeviceEventWatcherEffectExecution): Promise<{
    execution: ConnectedDeviceEventWatcherEffectExecution;
    claimed: boolean;
  }>;
  updateEventWatcherEffectExecution(
    executionId: string,
    changes: Partial<ConnectedDeviceEventWatcherEffectExecution>,
  ): Promise<ConnectedDeviceEventWatcherEffectExecution | null>;
  countEventWatcherAttemptsSince(userId: string, watcherId: string, since: Date): Promise<number>;
  recordEventWatcherSuccess(userId: string, watcherId: string, changes: {
    lastAttemptedAt: Date;
    lastTriggeredAt: Date;
    lastMatchedEventId: string;
    targetConversationId?: string | null;
    updatedAt: Date;
  }): Promise<ConnectedDeviceEventWatcher | null>;
  recordEventWatcherError(userId: string, watcherId: string, changes: {
    lastAttemptedAt: Date;
    lastErrorAt: Date;
    lastError: string;
    updatedAt: Date;
  }): Promise<ConnectedDeviceEventWatcher | null>;
  disableEventWatchersForDevice(userId: string, deviceId: string, error: string): Promise<number>;
}
