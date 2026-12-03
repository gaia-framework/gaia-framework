import type {
  ConnectedDevice,
  ListConnectedDeviceEventsOptions,
  ListConnectedDeviceCommandsOptions,
  ConnectedDeviceActionAudit,
  ConnectedDeviceCommandHistoryItem,
  ConnectedDeviceEvent,
  ConnectedDeviceEventRule,
  ConnectedDeviceEnrollment,
  ConnectedDeviceRuntime,
  CreateConnectedDeviceEventRuleRequest,
  CreateConnectedDeviceEnrollmentRequest,
  CreateConnectedDeviceEnrollmentResponse,
  LocalAgentSessionView,
  GaiaFrameworkClient,
  RotateConnectedDeviceCredentialResponse,
  UpdateConnectedDeviceEventRuleRequest,
} from '@gaia-framework/browser-sdk';

export class ConnectedDevicesService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  listDevices(): Promise<ConnectedDevice[]> {
    return this.client.connectedDevices.listDevices();
  }

  createEnrollment(input: CreateConnectedDeviceEnrollmentRequest): Promise<CreateConnectedDeviceEnrollmentResponse> {
    return this.client.connectedDevices.createEnrollment(input);
  }

  listEnrollments(options: { limit?: number; offset?: number; status?: ConnectedDeviceEnrollment['status'] } = {}): Promise<ConnectedDeviceEnrollment[]> {
    return this.client.connectedDevices.listEnrollments(options);
  }

  revokeEnrollment(enrollmentId: string): Promise<ConnectedDeviceEnrollment> {
    return this.client.connectedDevices.revokeEnrollment(enrollmentId);
  }

  listDeviceRuntimes(): Promise<ConnectedDeviceRuntime[]> {
    return this.client.connectedDevices.listDeviceRuntimes();
  }

  listEventRules(options: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceEventRule[]> {
    return this.client.connectedDevices.listEventRules(options);
  }

  createEventRule(input: CreateConnectedDeviceEventRuleRequest): Promise<ConnectedDeviceEventRule> {
    return this.client.connectedDevices.createEventRule(input);
  }

  updateEventRule(ruleId: string, input: UpdateConnectedDeviceEventRuleRequest): Promise<ConnectedDeviceEventRule> {
    return this.client.connectedDevices.updateEventRule(ruleId, input);
  }

  deleteEventRule(ruleId: string): Promise<void> {
    return this.client.connectedDevices.deleteEventRule(ruleId);
  }

  disconnectDevice(deviceId: string): Promise<ConnectedDevice> {
    return this.client.connectedDevices.disconnectDevice(deviceId);
  }

  revokeDevice(deviceId: string): Promise<ConnectedDevice> {
    return this.client.connectedDevices.revokeDevice(deviceId);
  }

  deleteDevice(deviceId: string): Promise<void> {
    return this.client.connectedDevices.deleteDevice(deviceId);
  }

  rotateDeviceCredential(deviceId: string): Promise<RotateConnectedDeviceCredentialResponse> {
    return this.client.connectedDevices.rotateDeviceCredential(deviceId);
  }

  listAudit(deviceId: string): Promise<ConnectedDeviceActionAudit[]> {
    return this.client.connectedDevices.listAudit(deviceId);
  }

  listEvents(deviceId: string, options: { limit?: number; offset?: number; eventType?: string } = {}): Promise<ConnectedDeviceEvent[]> {
    return this.client.connectedDevices.listEvents(deviceId, options);
  }

  listFleetEvents(options: ListConnectedDeviceEventsOptions = {}): Promise<ConnectedDeviceEvent[]> {
    return this.client.connectedDevices.listEvents(options);
  }

  listCommands(options: ListConnectedDeviceCommandsOptions = {}): Promise<ConnectedDeviceCommandHistoryItem[]> {
    return this.client.connectedDevices.listCommands(options);
  }

  listDeviceCommands(deviceId: string, options: { status?: string; action?: string; runtimeKind?: ConnectedDevice['runtimeKind']; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceCommandHistoryItem[]> {
    return this.client.connectedDevices.listDeviceCommands(deviceId, options);
  }

  listLocalAgentSessions(): Promise<LocalAgentSessionView[]> {
    return this.client.connectedDevices.listLocalAgentSessions();
  }

  disconnectLocalAgentSession(sessionId: string): Promise<LocalAgentSessionView> {
    return this.client.connectedDevices.disconnectLocalAgentSession(sessionId);
  }

  deleteLocalAgentSession(sessionId: string): Promise<void> {
    return this.client.connectedDevices.deleteLocalAgentSession(sessionId);
  }
}
