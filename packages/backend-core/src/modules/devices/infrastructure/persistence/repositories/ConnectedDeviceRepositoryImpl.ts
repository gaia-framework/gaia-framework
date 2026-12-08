import { inject, injectable } from "inversify";
import { ConnectedDevice, ConnectedDeviceActionAudit, ConnectedDeviceCommandHistoryItem, ConnectedDeviceConnection, ConnectedDeviceCredential, ConnectedDeviceCommand, ConnectedDeviceEnrollment, ConnectedDeviceEvent, ConnectedDeviceEventDeliveryHealth, ConnectedDeviceEventWatcher, ConnectedDeviceEventWatcherEffectExecution, ConnectedDeviceEventWatcherExecution } from "../../../domain/entities/ConnectedDevice.js";
import { ConnectedDeviceEventRetentionResult, ConnectedDeviceRepository } from "../../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { DeviceTypes } from "../../di/types.js";
import { ConnectedDeviceDao } from "../dao/ConnectedDeviceDao.js";

@injectable()
export class ConnectedDeviceRepositoryImpl implements ConnectedDeviceRepository {
  constructor(@inject(DeviceTypes.ConnectedDeviceDao) private readonly dao: ConnectedDeviceDao) {}

  createDevice(device: ConnectedDevice): Promise<ConnectedDevice> { return this.dao.createDevice(device); }
  updateDevice(deviceId: string, userId: string, changes: Partial<ConnectedDevice>): Promise<ConnectedDevice | null> { return this.dao.updateDevice(deviceId, userId, changes); }
  deleteDevice(deviceId: string, userId: string): Promise<boolean> { return this.dao.deleteDevice(deviceId, userId); }
  findDeviceById(userId: string, deviceId: string): Promise<ConnectedDevice | null> { return this.dao.findDeviceById(userId, deviceId); }
  findDeviceByGlobalId(deviceId: string): Promise<ConnectedDevice | null> { return this.dao.findDeviceByGlobalId(deviceId); }
  listDevices(userId: string): Promise<ConnectedDevice[]> { return this.dao.listDevices(userId); }
  createConnection(connection: ConnectedDeviceConnection): Promise<ConnectedDeviceConnection> { return this.dao.createConnection(connection); }
  activateLocalAgentConnection(connection: ConnectedDeviceConnection): Promise<ConnectedDeviceConnection | null> { return this.dao.activateLocalAgentConnection(connection); }
  touchLocalAgentConnection(sessionId: string, ownerGeneration: number, heartbeatAt: Date, eventDeliveryHealth?: ConnectedDeviceEventDeliveryHealth): Promise<boolean> { return this.dao.touchLocalAgentConnection(sessionId, ownerGeneration, heartbeatAt, eventDeliveryHealth); }
  disconnectLocalAgentConnection(sessionId: string, ownerGeneration: number, disconnectedAt: Date): Promise<boolean> { return this.dao.disconnectLocalAgentConnection(sessionId, ownerGeneration, disconnectedAt); }
  deleteConnectionBySessionId(sessionId: string): Promise<void> { return this.dao.deleteConnectionBySessionId(sessionId); }
  updateConnectionBySessionId(sessionId: string, changes: Partial<ConnectedDeviceConnection>): Promise<ConnectedDeviceConnection | null> { return this.dao.updateConnectionBySessionId(sessionId, changes); }
  findConnectionBySessionId(sessionId: string): Promise<ConnectedDeviceConnection | null> { return this.dao.findConnectionBySessionId(sessionId); }
  listConnectionsForUser(userId: string): Promise<ConnectedDeviceConnection[]> { return this.dao.listConnectionsForUser(userId); }
  listStaleConnectedConnections(cutoff: Date): Promise<ConnectedDeviceConnection[]> { return this.dao.listStaleConnectedConnections(cutoff); }
  markStaleConnectedConnectionsDisconnected(cutoff: Date, disconnectedAt: Date): Promise<ConnectedDeviceConnection[]> {
    return this.dao.markStaleConnectedConnectionsDisconnected(cutoff, disconnectedAt);
  }
  tryAcquireLivenessSweepLease(input: Parameters<ConnectedDeviceDao["tryAcquireLivenessSweepLease"]>[0]): Promise<boolean> {
    return this.dao.tryAcquireLivenessSweepLease(input);
  }
  releaseLivenessSweepLease(ownerId: string): Promise<void> {
    return this.dao.releaseLivenessSweepLease(ownerId);
  }
  listConnections(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]> { return this.dao.listConnections(userId, deviceId); }
  listConnectedConnectionsForUser(userId: string): Promise<ConnectedDeviceConnection[]> { return this.dao.listConnectedConnectionsForUser(userId); }
  listLatestConnectionsForDevices(userId: string, deviceIds: string[]): Promise<Map<string, ConnectedDeviceConnection>> { return this.dao.listLatestConnectionsForDevices(userId, deviceIds); }
  listActiveConnectionsForDevice(userId: string, deviceId: string): Promise<ConnectedDeviceConnection[]> { return this.dao.listActiveConnectionsForDevice(userId, deviceId); }
  createCredential(credential: ConnectedDeviceCredential): Promise<ConnectedDeviceCredential> { return this.dao.createCredential(credential); }
  updateCredential(credentialId: string, changes: Partial<ConnectedDeviceCredential>): Promise<ConnectedDeviceCredential | null> { return this.dao.updateCredential(credentialId, changes); }
  touchCredentialLastUsedAt(credentialId: string, lastUsedAt: Date): Promise<boolean> { return this.dao.touchCredentialLastUsedAt(credentialId, lastUsedAt); }
  findCredentialByPrefix(keyPrefix: string): Promise<ConnectedDeviceCredential | null> { return this.dao.findCredentialByPrefix(keyPrefix); }
  listActiveCredentialsForDevice(userId: string, deviceId: string): Promise<ConnectedDeviceCredential[]> { return this.dao.listActiveCredentialsForDevice(userId, deviceId); }
  listMqttCredentialsNeedingBrokerRevocation(now: Date, limit: number): Promise<ConnectedDeviceCredential[]> { return this.dao.listMqttCredentialsNeedingBrokerRevocation(now, limit); }
  activateCredentialAndRevokeOthers(input: { credentialId: string; userId: string; deviceId: string; activatedAt: Date }): Promise<{ credential: ConnectedDeviceCredential; revoked: ConnectedDeviceCredential[] } | null> { return this.dao.activateCredentialAndRevokeOthers(input); }
  revokeActiveCredentialsForDevice(userId: string, deviceId: string, revokedAt: Date, exceptCredentialId?: string): Promise<number> { return this.dao.revokeActiveCredentialsForDevice(userId, deviceId, revokedAt, exceptCredentialId); }
  createEnrollment(enrollment: ConnectedDeviceEnrollment): Promise<ConnectedDeviceEnrollment> { return this.dao.createEnrollment(enrollment); }
  consumeEnrollmentAndCreateDevice(input: Parameters<ConnectedDeviceDao["consumeEnrollmentAndCreateDevice"]>[0]) { return this.dao.consumeEnrollmentAndCreateDevice(input); }
  updateEnrollment(enrollmentId: string, changes: Partial<ConnectedDeviceEnrollment>): Promise<ConnectedDeviceEnrollment | null> { return this.dao.updateEnrollment(enrollmentId, changes); }
  findEnrollmentById(userId: string, enrollmentId: string): Promise<ConnectedDeviceEnrollment | null> { return this.dao.findEnrollmentById(userId, enrollmentId); }
  findEnrollmentByLookupHash(userCodeLookupHash: string): Promise<ConnectedDeviceEnrollment | null> { return this.dao.findEnrollmentByLookupHash(userCodeLookupHash); }
  claimPendingEnrollment(enrollmentId: string, changes: Partial<ConnectedDeviceEnrollment>): Promise<ConnectedDeviceEnrollment | null> { return this.dao.claimPendingEnrollment(enrollmentId, changes); }
  recordEnrollmentRedeemAttempt(input: { enrollmentId: string; attemptedAt: Date; maximumAttempts: number; status?: ConnectedDeviceEnrollment["status"] }): Promise<ConnectedDeviceEnrollment | null> { return this.dao.recordEnrollmentRedeemAttempt(input); }
  listEnrollments(userId: string, options?: { limit?: number; offset?: number; status?: string }): Promise<ConnectedDeviceEnrollment[]> { return this.dao.listEnrollments(userId, options); }
  createAudit(audit: ConnectedDeviceActionAudit): Promise<ConnectedDeviceActionAudit> { return this.dao.createAudit(audit); }
  updateAudit(auditId: string, changes: Partial<ConnectedDeviceActionAudit>): Promise<ConnectedDeviceActionAudit | null> { return this.dao.updateAudit(auditId, changes); }
  listAudit(userId: string, deviceId: string, options?: { limit?: number; offset?: number }): Promise<ConnectedDeviceActionAudit[]> { return this.dao.listAudit(userId, deviceId, options); }
  createEvent(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEvent> { return this.dao.createEvent(event); }
  createEventWithEvaluation(event: ConnectedDeviceEvent): Promise<ConnectedDeviceEvent> { return this.dao.createEventWithEvaluation(event); }
  ingestEventWithEvaluation(event: ConnectedDeviceEvent) { return this.dao.ingestEventWithEvaluation(event); }
  findEventById(eventId: string): Promise<ConnectedDeviceEvent | null> { return this.dao.findEventById(eventId); }
  findEventBySourceId(deviceId: string, sourceEventId: string): Promise<ConnectedDeviceEvent | null> { return this.dao.findEventBySourceId(deviceId, sourceEventId); }
  attachMediaToEvent(input: Parameters<ConnectedDeviceDao["attachMediaToEvent"]>[0]): Promise<ConnectedDeviceEvent | null> { return this.dao.attachMediaToEvent(input); }
  claimEventEvaluations(input: Parameters<ConnectedDeviceDao["claimEventEvaluations"]>[0]) { return this.dao.claimEventEvaluations(input); }
  claimEventEvaluationById(input: Parameters<ConnectedDeviceDao["claimEventEvaluationById"]>[0]) { return this.dao.claimEventEvaluationById(input); }
  renewEventEvaluationLease(eventIds: string[], leaseToken: string, leaseExpiresAt: Date): Promise<number> { return this.dao.renewEventEvaluationLease(eventIds, leaseToken, leaseExpiresAt); }
  completeEventEvaluations(eventIds: string[], leaseToken: string, completedAt: Date): Promise<number> { return this.dao.completeEventEvaluations(eventIds, leaseToken, completedAt); }
  deferEventEvaluation(input: Parameters<ConnectedDeviceDao["deferEventEvaluation"]>[0]): Promise<number> { return this.dao.deferEventEvaluation(input); }
  listUserEvents(userId: string, options?: { limit?: number; offset?: number; eventType?: string; severity?: string; hasMedia?: boolean; from?: Date; to?: Date }): Promise<ConnectedDeviceEvent[]> { return this.dao.listUserEvents(userId, options); }
  listEvents(userId: string, deviceId: string, options?: { limit?: number; offset?: number; eventType?: string; severity?: string; hasMedia?: boolean; from?: Date; to?: Date }): Promise<ConnectedDeviceEvent[]> { return this.dao.listEvents(userId, deviceId, options); }
  listLatestEventsForDevices(userId: string, deviceIds: string[], options?: { severities?: string[] }): Promise<Map<string, ConnectedDeviceEvent>> { return this.dao.listLatestEventsForDevices(userId, deviceIds, options); }
  countActiveConnectionsForDevices(userId: string, deviceIds: string[]): Promise<Map<string, number>> { return this.dao.countActiveConnectionsForDevices(userId, deviceIds); }
  countConnectionsSinceForDevices(userId: string, deviceIds: string[], since: Date): Promise<Map<string, number>> { return this.dao.countConnectionsSinceForDevices(userId, deviceIds, since); }
  pruneEvents(options: { olderThan?: Date; maxEventsPerDevice?: number; batchSize?: number; maxBatches?: number; abortSignal?: AbortSignal }): Promise<ConnectedDeviceEventRetentionResult> { return this.dao.pruneEvents(options); }
  createCommand(command: ConnectedDeviceCommand): Promise<ConnectedDeviceCommand> { return this.dao.createCommand(command); }
  findCommandById(commandId: string): Promise<ConnectedDeviceCommand | null> { return this.dao.findCommandById(commandId); }
  listCommandHistory(userId: string, options?: { deviceId?: string; status?: string; statusGroup?: "attention"; action?: string; runtimeKind?: string; from?: Date; to?: Date; limit?: number; offset?: number }): Promise<ConnectedDeviceCommandHistoryItem[]> { return this.dao.listCommandHistory(userId, options); }
  leaseCommandsForDevice(input: Parameters<ConnectedDeviceDao["leaseCommandsForDevice"]>[0]): Promise<ConnectedDeviceCommand[]> { return this.dao.leaseCommandsForDevice(input); }
  leaseCommandsForTransport(input: Parameters<ConnectedDeviceDao["leaseCommandsForTransport"]>[0]): Promise<ConnectedDeviceCommand[]> { return this.dao.leaseCommandsForTransport(input); }
  markCommandReceived(input: Parameters<ConnectedDeviceDao["markCommandReceived"]>[0]): Promise<ConnectedDeviceCommand | null> { return this.dao.markCommandReceived(input); }
  cancelCommand(input: Parameters<ConnectedDeviceDao["cancelCommand"]>[0]): Promise<ConnectedDeviceCommand | null> { return this.dao.cancelCommand(input); }
  leaseCommandCancellationsForTransport(input: Parameters<ConnectedDeviceDao["leaseCommandCancellationsForTransport"]>[0]): Promise<ConnectedDeviceCommand[]> { return this.dao.leaseCommandCancellationsForTransport(input); }
  markCommandCancellationDispatched(input: Parameters<ConnectedDeviceDao["markCommandCancellationDispatched"]>[0]): Promise<boolean> { return this.dao.markCommandCancellationDispatched(input); }
  acknowledgeCommandCancellation(input: Parameters<ConnectedDeviceDao["acknowledgeCommandCancellation"]>[0]): Promise<ConnectedDeviceCommand | null> { return this.dao.acknowledgeCommandCancellation(input); }
  completeCommand(input: Parameters<ConnectedDeviceDao["completeCommand"]>[0]): Promise<ConnectedDeviceCommand | null> { return this.dao.completeCommand(input); }
  expireCommands(now: Date): Promise<number> { return this.dao.expireCommands(now); }
  createEventWatcher(watcher: ConnectedDeviceEventWatcher): Promise<ConnectedDeviceEventWatcher> { return this.dao.createEventWatcher(watcher); }
  updateEventWatcher(userId: string, watcherId: string, changes: Partial<ConnectedDeviceEventWatcher>): Promise<ConnectedDeviceEventWatcher | null> { return this.dao.updateEventWatcher(userId, watcherId, changes); }
  deleteEventWatcher(userId: string, watcherId: string): Promise<boolean> { return this.dao.deleteEventWatcher(userId, watcherId); }
  findEventWatcherById(userId: string, watcherId: string): Promise<ConnectedDeviceEventWatcher | null> { return this.dao.findEventWatcherById(userId, watcherId); }

  listEventWatcherExecutions(userId: string, watcherId: string, checkId?: string): Promise<ConnectedDeviceEventWatcherExecution[]> {
    return this.dao.listEventWatcherExecutions(userId, watcherId, checkId);
  }
  listEventWatchers(userId: string, options?: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number }): Promise<ConnectedDeviceEventWatcher[]> { return this.dao.listEventWatchers(userId, options); }
  listEventWatchersForEvent(userId: string, eventType: string, deviceId: string): Promise<ConnectedDeviceEventWatcher[]> { return this.dao.listEventWatchersForEvent(userId, eventType, deviceId); }
  createEventWatcherExecution(execution: ConnectedDeviceEventWatcherExecution): Promise<ConnectedDeviceEventWatcherExecution> { return this.dao.createEventWatcherExecution(execution); }
  createOrGetEventWatcherExecution(execution: ConnectedDeviceEventWatcherExecution): Promise<ConnectedDeviceEventWatcherExecution> { return this.dao.createOrGetEventWatcherExecution(execution); }
  reserveEventWatcherExecution(input: Parameters<ConnectedDeviceDao["reserveEventWatcherExecution"]>[0]) { return this.dao.reserveEventWatcherExecution(input); }
  updateEventWatcherExecution(executionId: string, changes: Partial<ConnectedDeviceEventWatcherExecution>): Promise<ConnectedDeviceEventWatcherExecution | null> { return this.dao.updateEventWatcherExecution(executionId, changes); }
  createEventWatcherEffectExecutions(executions: ConnectedDeviceEventWatcherEffectExecution[]): Promise<ConnectedDeviceEventWatcherEffectExecution[]> { return this.dao.createEventWatcherEffectExecutions(executions); }
  claimEventWatcherEffectExecution(execution: ConnectedDeviceEventWatcherEffectExecution) { return this.dao.claimEventWatcherEffectExecution(execution); }
  updateEventWatcherEffectExecution(executionId: string, changes: Partial<ConnectedDeviceEventWatcherEffectExecution>) { return this.dao.updateEventWatcherEffectExecution(executionId, changes); }
  countEventWatcherAttemptsSince(userId: string, watcherId: string, since: Date): Promise<number> { return this.dao.countEventWatcherAttemptsSince(userId, watcherId, since); }
  recordEventWatcherSuccess(userId: string, watcherId: string, changes: Parameters<ConnectedDeviceDao["recordEventWatcherSuccess"]>[2]): Promise<ConnectedDeviceEventWatcher | null> { return this.dao.recordEventWatcherSuccess(userId, watcherId, changes); }
  recordEventWatcherError(userId: string, watcherId: string, changes: Parameters<ConnectedDeviceDao["recordEventWatcherError"]>[2]): Promise<ConnectedDeviceEventWatcher | null> { return this.dao.recordEventWatcherError(userId, watcherId, changes); }
  disableEventWatchersForDevice(userId: string, deviceId: string, error: string): Promise<number> { return this.dao.disableEventWatchersForDevice(userId, deviceId, error); }
}
