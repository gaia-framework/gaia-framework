import { inject, injectable, optional } from "inversify";
import { v4 as uuidv4 } from 'uuid';
import { SocketWrapper } from "../../../../../../shared/types/SocketWrapper.js";
import CoreTypes from "../../../../di/types.js";
import { ToolInvocationCoordinator } from "../../coordinator/ToolInvocationCoordinator.js";
import { LRUCache } from 'lru-cache';
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ConnectedDeviceActionAuditService } from "../../../../../../shared/application/services/devices/ConnectedDeviceActionAuditService.js";
import { ConnectedDeviceActionInvokeRequest, ConnectedDeviceActionsService } from "../../../../../../shared/application/services/devices/ConnectedDeviceActionsService.js";
import { SharedTypes } from "../../../../../../shared/di/types.js";
import { ConnectedDeviceCommandRouter } from "../../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js";
import {
  ConnectedDeviceInvocationSession,
  ConnectedDeviceSessionAuthority,
} from "../../../../../../shared/application/services/devices/ConnectedDeviceSessionAuthority.js";
import { LocalSocketInvocationRouter } from "../../../../../../infrastructure/routing/LocalSocketInvocationRouter.js";
import { ToolExecutionFailure } from "../../executors/ToolExecutionFailure.js";
import { deviceActionUnavailableMessage } from "../../executors/AppErrorToolFailure.js";

export type LocalAgentSessionStatus = "pending" | "connecting" | "connected" | "disconnected";
export type LocalAgentPermissionCategory = "read" | "write" | "shell" | "gui";

export interface LocalAgentPermissions {
  read: boolean;
  write: boolean;
  shell: boolean;
  gui: boolean;
}

export interface LocalAgentClientMetadata {
  kind?: string;
  version?: string;
}

export interface LocalAgentRuntimeMetadata {
  name: "linux";
  instance: string;
  profile?: string;
  executionIdentity: "desktop_user" | "dedicated_user" | "privileged";
  effectiveUserClass: "non_root" | "root";
  displayBackend: "x11" | "wayland" | "headless";
}

export type LocalAgentActionParameterValue = string | number | boolean;

export interface LocalAgentActionParameterOption {
  label: string;
  value: LocalAgentActionParameterValue;
}

export interface LocalAgentActionParameterDescriptor {
  name: string;
  label: string;
  type: "string" | "number" | "integer" | "boolean" | "enum";
  required?: boolean;
  description?: string;
  defaultValue?: LocalAgentActionParameterValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: LocalAgentActionParameterOption[];
  advanced?: boolean;
}

export interface LocalAgentActionDescriptor {
  action: string;
  capability: string;
  capabilityLabel: string;
  label: string;
  kind: "sensor" | "actuator";
  parameters?: LocalAgentActionParameterDescriptor[];
}

export interface LocalAgentEventDescriptor {
  event: string;
  capability: string;
  capabilityLabel: string;
  label: string;
  delivery?: {
    mode: "best_effort" | "latest_state" | "durable_event";
    maximumAgeMs?: number;
  };
}

export type LocalAgentIdentityMode = "standalone" | "bridged" | "subdevice";
export type LocalAgentTransport = "local_agent_websocket" | "usb_serial_bridge" | "embedded_http";

export interface LocalAgentComponent {
  id: string;
  type: string;
  label?: string;
  role?: string;
  connection?: string;
  status: "online" | "degraded" | "offline" | "unknown";
  lastSeenAt?: string;
  details?: Record<string, string | number | boolean | null>;
}

export type LocalAgentActionAvailabilityStatus = "available" | "unavailable" | "degraded";

export interface LocalAgentActionAvailability {
  action: string;
  status: LocalAgentActionAvailabilityStatus;
  componentId?: string;
  reason?: string;
  updatedAt: string;
}

export interface LocalAgentHelloPayload {
  deviceName?: string;
  deviceKind?: string;
  identityMode?: LocalAgentIdentityMode;
  transport?: LocalAgentTransport;
  physicalLink?: string | null;
  parentDeviceId?: string | null;
  gatewayDeviceId?: string | null;
  components?: LocalAgentComponent[];
  platform?: string;
  allowedRoots?: string[];
  workingDirectory?: string;
  permissions?: Partial<LocalAgentPermissions>;
  runtime?: LocalAgentRuntimeMetadata;
  deviceId?: string;
  client?: LocalAgentClientMetadata;
  supportedActions?: string[];
  actionDescriptors?: LocalAgentActionDescriptor[];
  actionAvailability?: LocalAgentActionAvailability[];
  supportedEvents?: string[];
  eventDescriptors?: LocalAgentEventDescriptor[];
  realtimeMediaSources?: import("@gaia-framework/connected-device-protocol").RealtimeMediaSourceDescriptor[];
}

export interface LocalAgentSessionRecord {
  sessionId: string;
  userId: string;
  deviceId?: string;
  connectionId?: string;
  conversationId?: string;
  label?: string;
  status: LocalAgentSessionStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  connectedAt?: string;
  disconnectedAt?: string;
  metadata?: LocalAgentHelloPayload;
}

export type LocalAgentSessionView = Omit<LocalAgentSessionRecord, "userId">;

export interface CreateLocalAgentSessionOptions {
  label?: string;
  conversationId?: string;
  expiresInMinutes?: number;
  deviceId?: string;
}

export interface LocalAgentDirectoryTreeNode {
  name: string;
  type: "directory" | "file";
  children?: LocalAgentDirectoryTreeNode[];
}

@injectable()
export class LocalAgentToolService implements ConnectedDeviceActionsService {
  private readonly defaultTimeToLive = 1000 * 60 * 60 * 24;

  private readonly sessionRecords = new LRUCache<string, LocalAgentSessionRecord>({
    ttl: this.defaultTimeToLive,
    ttlAutopurge: true,
  });

  private readonly activeSessionByUser = new LRUCache<string, string>({
    ttl: this.defaultTimeToLive,
    ttlAutopurge: true,
  });

  private readonly sessionWebSocketMap = new LRUCache<string, SocketWrapper>({
    ttl: this.defaultTimeToLive,
    ttlAutopurge: true,
  });
  private readonly commandRouter: ConnectedDeviceCommandRouter;

  constructor(
    @inject(CoreTypes.ToolInvocationCoordinator) coordinator: ToolInvocationCoordinator,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(SharedTypes.ConnectedDeviceActionAuditService) @optional() private readonly auditService?: ConnectedDeviceActionAuditService,
    @inject(SharedTypes.ConnectedDeviceCommandRouter) @optional() commandRouter?: ConnectedDeviceCommandRouter,
    @inject(SharedTypes.ConnectedDeviceSessionAuthority) @optional() private readonly sessionAuthority?: ConnectedDeviceSessionAuthority,
    @inject(SharedTypes.ConnectedDeviceActionsService) @optional() private readonly connectedDeviceActions?: ConnectedDeviceActionsService,
  ) {
    this.commandRouter = commandRouter ?? new LocalSocketInvocationRouter(coordinator, "connected-device");
  }

  async createSession(userId: string, options: CreateLocalAgentSessionOptions = {}): Promise<LocalAgentSessionRecord> {
    if (!userId) {
      throw new Error('User ID is required to initialize local agent');
    }

    const sessionId = uuidv4();
    const now = new Date();
    const ttl = this.resolveTtl(options.expiresInMinutes);
    const record: LocalAgentSessionRecord = {
      sessionId,
      userId,
      deviceId: options.deviceId,
      conversationId: options.conversationId,
      label: options.label,
      status: "pending",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ttl).toISOString(),
    };

    await this.sessionAuthority?.createPendingInvocationSession({
      sessionId,
      userId,
      deviceId: options.deviceId,
      conversationId: options.conversationId,
      label: options.label,
      expiresAt: new Date(record.expiresAt),
    });
    this.loggerService.info(`Created pending local agent session ${sessionId} for user ${userId}`);
    this.sessionRecords.set(sessionId, record, { ttl });
    this.activeSessionByUser.set(userId, sessionId, { ttl });

    return record;
  }

  async init(userId?: string, conversationId?: string, options: Omit<CreateLocalAgentSessionOptions, "conversationId"> = {}): Promise<string> {
    const record = await this.createSession(userId ?? "", { ...options, conversationId });
    return record.sessionId;
  }

  async listSessions(userId: string): Promise<LocalAgentSessionRecord[]> {
    if (this.sessionAuthority) {
      const durableSessions = await this.sessionAuthority.listInvocationSessions(userId);
      return durableSessions
        .map(session => this.toLocalAgentSessionRecord(
          session,
          this.sessionRecords.get(session.sessionId)?.metadata,
        ))
        .filter(record => new Date(record.expiresAt).getTime() > Date.now())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    return [...this.sessionRecords.values()]
      .filter(record => record.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listSessionViews(userId: string): Promise<LocalAgentSessionView[]> {
    return (await this.listSessions(userId)).map(record => this.toSessionView(record));
  }

  async getSession(userId: string, sessionId: string): Promise<LocalAgentSessionRecord> {
    const record = this.sessionAuthority
      ? await this.loadDurableSession(sessionId)
      : this.sessionRecords.get(sessionId);
    if (!record || record.userId !== userId) {
      throw new Error(`No local agent session found for session: ${sessionId}`);
    }

    return record;
  }

  async getSessionView(userId: string, sessionId: string): Promise<LocalAgentSessionView> {
    return this.toSessionView(await this.getSession(userId, sessionId));
  }

  async verifySession(sessionId: string): Promise<string> {
    this.loggerService.info(`Verifying local agent session: ${sessionId}`);
    const record = this.sessionAuthority
      ? await this.loadDurableSession(sessionId)
      : this.sessionRecords.get(sessionId);
    if (!record || !this.isSessionConnectable(record)) {
      throw new Error(`No user found for session: ${sessionId}`);
    }

    return record.userId;
  }

  async getConversationId(sessionId: string): Promise<string | undefined> {
    return (
      this.sessionAuthority
        ? await this.loadDurableSession(sessionId)
        : this.sessionRecords.get(sessionId)
    )?.conversationId;
  }

  async registerWebSocketConnection(socket: SocketWrapper): Promise<void> {
    this.loggerService.info(`Registering WebSocket connection for local agent with sessionId: ${socket.sessionId}`);

    if (!socket.sessionId) {
      throw new Error('Session ID is required to register WebSocket connection');
    }

    const record = this.sessionAuthority
      ? await this.getSession(socket.userId, socket.sessionId)
      : this.sessionRecords.get(socket.sessionId);
    if (!record) {
      throw new Error(`No local agent session found for socket session: ${socket.sessionId}`);
    }
    if (record.userId !== socket.userId) {
      throw new Error(`No local agent session found for socket session: ${socket.sessionId}`);
    }
    if (!this.isSessionConnectable(record)) {
      throw new Error(`No local agent session found for socket session: ${socket.sessionId}`);
    }

    const previousSocket = this.sessionWebSocketMap.get(socket.sessionId);
    const previousRecord = this.sessionRecords.get(socket.sessionId);
    this.sessionWebSocketMap.set(socket.sessionId, socket, { ttl: this.getRemainingTtl(record) });
    this.updateSessionRecord(socket.sessionId, {
      connectionId: socket.connectionId,
      status: "connecting",
      updatedAt: new Date().toISOString(),
      disconnectedAt: undefined,
    });
    try {
      socket.ownerGeneration = await this.commandRouter.register(socket.sessionId, socket);
    } catch (error) {
      if (this.sessionWebSocketMap.get(socket.sessionId) === socket) {
        if (previousSocket) {
          this.sessionWebSocketMap.set(socket.sessionId, previousSocket, {
            ttl: this.getRemainingTtl(record),
          });
        } else {
          this.sessionWebSocketMap.delete(socket.sessionId);
        }
        if (previousRecord) {
          this.sessionRecords.set(socket.sessionId, previousRecord, {
            ttl: this.getRemainingTtl(previousRecord),
          });
        }
      }
      throw error;
    }
  }

  updateSessionHello(sessionId: string, payload: LocalAgentHelloPayload, deviceId?: string): LocalAgentSessionRecord {
    const record = this.requireSessionRecord(sessionId);
    this.assertRuntimeBinding(record.metadata?.runtime, payload.runtime);
    const resolvedDeviceId = deviceId ?? payload.deviceId ?? record.deviceId;
    if (record.deviceId && resolvedDeviceId !== record.deviceId) {
      throw new Error(`Local agent session ${sessionId} is bound to device ${record.deviceId}`);
    }

    const now = new Date().toISOString();
    const updated = this.updateSessionRecord(sessionId, {
      deviceId: resolvedDeviceId,
      status: "connected",
      connectedAt: record.connectedAt ?? now,
      disconnectedAt: undefined,
      updatedAt: now,
      metadata: {
        ...payload,
        permissions: this.normalizePermissions(payload.permissions),
        supportedActions: this.normalizeSupportedActions(payload.supportedActions),
        actionDescriptors: this.normalizeActionDescriptors(payload.actionDescriptors, payload.supportedActions),
        actionAvailability: this.normalizeActionAvailability(payload.actionAvailability, payload.supportedActions, payload.actionDescriptors),
        supportedEvents: this.normalizeSupportedActions(payload.supportedEvents),
        eventDescriptors: this.normalizeEventDescriptors(payload.eventDescriptors, payload.supportedEvents),
      },
    });

    this.loggerService.info(`Local agent session ${sessionId} completed hello handshake`);
    return updated;
  }

  updateSessionCapabilities(sessionId: string, payload: Partial<LocalAgentHelloPayload>, deviceId?: string): LocalAgentSessionRecord {
    const record = this.requireSessionRecord(sessionId);
    const resolvedDeviceId = deviceId ?? payload.deviceId ?? record.deviceId;
    if (record.deviceId && resolvedDeviceId !== record.deviceId) {
      throw new Error(`Local agent session ${sessionId} is bound to device ${record.deviceId}`);
    }

    const base = record.metadata ?? {};
    const merged: LocalAgentHelloPayload = {
      ...base,
      ...payload,
      permissions: base.permissions,
      deviceId: resolvedDeviceId,
    };
    const now = new Date().toISOString();
    const updated = this.updateSessionRecord(sessionId, {
      deviceId: resolvedDeviceId,
      status: "connected",
      disconnectedAt: undefined,
      updatedAt: now,
      metadata: {
        ...merged,
        permissions: this.normalizePermissions(merged.permissions),
        supportedActions: this.normalizeSupportedActions(merged.supportedActions),
        actionDescriptors: this.normalizeActionDescriptors(merged.actionDescriptors, merged.supportedActions),
        actionAvailability: this.normalizeActionAvailability(merged.actionAvailability, merged.supportedActions, merged.actionDescriptors),
        supportedEvents: this.normalizeSupportedActions(merged.supportedEvents),
        eventDescriptors: this.normalizeEventDescriptors(merged.eventDescriptors, merged.supportedEvents),
      },
    });

    this.loggerService.info(`Local agent session ${sessionId} refreshed capabilities`);
    return updated;
  }

  async removeWebSocketConnection(
    sessionId: string,
    socket?: SocketWrapper,
  ): Promise<boolean> {
    this.loggerService.info(`Removing WebSocket connection for local agent with sessionId: ${sessionId}`);
    const currentSocket = this.sessionWebSocketMap.get(sessionId);
    if (!currentSocket || (socket && currentSocket !== socket)) {
      return false;
    }

    const released = await this.commandRouter.unregister(sessionId, socket);
    this.sessionWebSocketMap.delete(sessionId);

    if (released && this.sessionRecords.has(sessionId)) {
      this.updateSessionRecord(sessionId, {
        status: "disconnected",
        connectionId: undefined,
        disconnectedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
    return released;
  }

  async disconnectSession(userId: string, sessionId: string): Promise<LocalAgentSessionView> {
    await this.getSession(userId, sessionId);
    const disconnectedAt = new Date();
    await this.sessionAuthority?.disconnectInvocationSession(
      sessionId,
      disconnectedAt,
    );
    const updated = this.updateSessionRecord(sessionId, {
      status: "disconnected",
      connectionId: undefined,
      disconnectedAt: disconnectedAt.toISOString(),
      updatedAt: disconnectedAt.toISOString(),
    });
    this.sessionWebSocketMap.delete(sessionId);
    await this.closeRoutedSession(sessionId, 1000, "user_disconnect");

    return this.toSessionView(updated);
  }

  async deleteSession(userId: string, sessionId: string): Promise<void> {
    const record = await this.getSession(userId, sessionId);
    await this.sessionAuthority?.deleteInvocationSession(sessionId);
    this.sessionWebSocketMap.delete(sessionId);
    await this.closeRoutedSession(sessionId, 1000, "session_deleted");
    this.sessionRecords.delete(sessionId);

    if (this.activeSessionByUser.get(record.userId) === sessionId) {
      this.activeSessionByUser.delete(record.userId);
    }
  }

  isCurrentCodeSocket(socket: SocketWrapper): boolean {
    const id = socket.sessionId;
    if (!id || this.sessionWebSocketMap.get(id) !== socket) return false;
    const session = this.getSessionById(id);
    const actions = session?.metadata?.supportedActions;
    return session?.status === 'connected' && session.userId === socket.userId &&
      !!socket.deviceId && session.deviceId === socket.deviceId &&
      actions?.length === 1 && actions[0] === 'local_agent_code_workspace';
  }

  getSessionById(sessionId: string): LocalAgentSessionRecord | undefined {
    return this.sessionRecords.get(sessionId);
  }

  sendMessageToWebSocket(sessionId: string, message: any): void {
    const ws = this.sessionWebSocketMap.get(sessionId);
    if (ws) {
      ws.send(JSON.stringify(message));
    } else {
      this.loggerService.warn(`No WebSocket connection found for local agent with sessionId: ${sessionId}`);
    }
  }

  async mouseMove(params: { x: number, y: number, displayId?: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'move mouse');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait(userId!, "local_agent_mouse_move", payload, 10000, deviceId);
    return JSON.stringify(result);
  }

  async mouseClick(params: { x: number, y: number, displayId?: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'click mouse');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait(userId!, "local_agent_mouse_click", { ...payload, button: 1 }, 10000, deviceId);
    return JSON.stringify(result);
  }

  async typeText(params: { text: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'type text');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait(userId!, "local_agent_type_text", payload, 10000, deviceId);
    return JSON.stringify(result);
  }

  async keypress(params: { keys: string[], deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'press keys');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait(userId!, "local_agent_keypress", payload, 10000, deviceId);
    return JSON.stringify(result);
  }

  async takeScreenshot(params: { mode?: string, displayId?: string, deviceId?: string } = {}, userId?: string): Promise<any> {
    this.requireUserId(userId, 'take screenshot');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait<{
      image?: string;
      screenshots?: Array<{
        displayId?: string;
        deviceName?: string;
        primary?: boolean;
        bounds?: { x: number; y: number; width: number; height: number };
        width?: number;
        height?: number;
        image?: string;
        mediaId?: string;
      }>;
    }>(userId!, "local_agent_take_screenshot", payload, 120_000, deviceId);
    if (result.screenshots?.length) {
      return result.screenshots.flatMap((screenshot, index) => {
        if (!screenshot.image && !screenshot.mediaId) {
          return [];
        }

        const bounds = screenshot.bounds;
        const label = [
          `Screenshot ${index + 1} of ${result.screenshots?.length}.`,
          `displayId=${screenshot.displayId ?? `display-${index + 1}`}.`,
          screenshot.deviceName ? `deviceName=${screenshot.deviceName}.` : undefined,
          `primary=${Boolean(screenshot.primary)}.`,
          bounds
            ? `Global bounds: x=${bounds.x}, y=${bounds.y}, width=${bounds.width}, height=${bounds.height}.`
            : `Image size: width=${screenshot.width}, height=${screenshot.height}.`,
          bounds
            ? `Use local screenshot coordinates x=0..${bounds.width - 1}, y=0..${bounds.height - 1}; for mouse tools, pass displayId with local x/y and the local agent will apply the global offset automatically.`
            : `Use local screenshot coordinates x=0..${(screenshot.width ?? 1) - 1}, y=0..${(screenshot.height ?? 1) - 1}.`,
        ].filter(Boolean).join(' ');

        return [
          { type: "input_text", text: label },
          {
            type: "input_image",
            detail: "high",
            ...(screenshot.mediaId
              ? { mediaId: screenshot.mediaId }
              : { image_url: `data:image/png;base64,${screenshot.image}` })
          },
        ];
      });
    }

    if (!result.image) {
      throw new Error("No image data received from local agent");
    }

    return [{
      type: "input_image",
      detail: "high",
      image_url: `data:image/png;base64,${result.image}`
    }];
  }

  async getDisplayInfo(userId?: string, deviceId?: string): Promise<any> {
    this.requireUserId(userId, 'get display info');
    return this.sendAndAwait(userId!, "local_agent_get_display_info", {}, 5000, deviceId);
  }

  async getCurrentWorkingDirectory(userId?: string, deviceId?: string): Promise<string> {
    this.requireUserId(userId, 'get current working directory');
    const { cwd } = await this.sendAndAwait<{ cwd: string }>(
      userId!,
      "local_agent_get_current_working_directory",
      undefined,
      100000,
      deviceId,
    );

    return cwd;
  }

  async writeFile(params: { path: string, content: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'write file');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait(userId!, "local_agent_write_file", payload, 30000, deviceId);
    return JSON.stringify(result);
  }

  async readFile(params: { path: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'read file');
    const { deviceId, ...payload } = params;
    const { content } = await this.sendAndAwait<{ content: string }>(
      userId!,
      "local_agent_read_file",
      payload,
      100000,
      deviceId,
    );

    return content;
  }

  async listFiles(params: { path: string, deviceId?: string }, userId?: string): Promise<string[]> {
    this.requireUserId(userId, 'list files');
    const { deviceId, ...payload } = params;
    const { files } = await this.sendAndAwait<{ files: string[] }>(
      userId!,
      "local_agent_list_files",
      payload,
      100000,
      deviceId,
    );

    return files;
  }

  async getOperatingSystem(userId?: string, deviceId?: string): Promise<string> {
    this.requireUserId(userId, 'get operating system');
    const { os } = await this.sendAndAwait<{ os: string }>(
      userId!,
      "local_agent_get_operating_system",
      undefined,
      100000,
      deviceId,
    );

    return os;
  }

  async getDirectoryTree(params: { path: string, depth?: number, deviceId?: string }, userId?: string): Promise<LocalAgentDirectoryTreeNode[]> {
    this.requireUserId(userId, 'get directory tree');
    const { deviceId, ...payload } = params;
    const { tree } = await this.sendAndAwait<{ tree: LocalAgentDirectoryTreeNode[] }>(
      userId!,
      "local_agent_get_directory_tree",
      payload,
      100000,
      deviceId,
    );

    return tree;
  }

  async changeDirectory(params: { path: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'change directory');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait(userId!, "local_agent_change_directory", payload, 30000, deviceId);
    return JSON.stringify(result);
  }

  async executeShellCommand(params: { command: string, cwd?: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'execute shell command');
    this.loggerService.info(`Executing shell command on client for user: ${userId}`);
    const { deviceId, ...payload } = params;

    const output = await this.sendAndAwait<{ stdout?: string, stderr?: string, exitCode?: number }>(
      userId!,
      "local_agent_execute_shell_command",
      payload,
      100000,
      deviceId,
    );

    return JSON.stringify(output);
  }

  async deleteFile(params: { path: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'delete file');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait(userId!, "local_agent_delete_file", payload, 30000, deviceId);
    return JSON.stringify(result);
  }

  async moveFile(params: { sourcePath: string, destinationPath: string, deviceId?: string }, userId?: string): Promise<string> {
    this.requireUserId(userId, 'move file');
    const { deviceId, ...payload } = params;
    const result = await this.sendAndAwait(userId!, "local_agent_move_file", payload, 30000, deviceId);
    return JSON.stringify(result);
  }

  async invoke<T = unknown>(userId: string, request: ConnectedDeviceActionInvokeRequest): Promise<T> {
    if (request.deviceId && this.connectedDeviceActions && this.connectedDeviceActions !== this) {
      return this.connectedDeviceActions.invoke<T>(userId, request);
    }

    return this.invokeWebSocket<T>(userId, request);
  }

  async invokeWebSocket<T = unknown>(userId: string, request: ConnectedDeviceActionInvokeRequest): Promise<T> {
    if (!request.action) {
      throw new ToolExecutionFailure(
        "connected_device_action_invalid", false, "not_executed", "Specify a valid device action.",
      );
    }

    const record = await this.resolveInvocationSession(userId, request);
    const sessionId = record.sessionId;
    const permissionCategory = request.requiredPermission ?? this.permissionForAction(request.action);
    const auditId = (await this.auditService?.startActionAudit({
      userId,
      sessionId,
      action: request.action,
      permissionCategory,
      targetSummary: this.buildTargetSummary(request.action, request.payload, request.deviceId),
    }))?.id;

    await this.authorizeInvocation(
      record,
      userId,
      request.action,
      permissionCategory,
      auditId,
    );

    return this.dispatchInvocation<T>(record, userId, request, auditId);
  }

  private async authorizeInvocation(
    record: LocalAgentSessionRecord,
    userId: string,
    action: string,
    permissionCategory: LocalAgentPermissionCategory,
    auditId?: string,
  ): Promise<void> {
    try {
      this.assertSupportedAction(record, action);
      this.assertActionAvailable(record, action);
      this.assertPermission(record, permissionCategory);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.loggerService.warn(`Local agent action blocked: sessionId=${record.sessionId}, userId=${userId}, action=${action}, permissionCategory=${permissionCategory}`);
      await this.auditService?.completeActionAudit(auditId, "blocked", message);
      throw error;
    }
  }

  private async dispatchInvocation<T>(
    record: LocalAgentSessionRecord,
    userId: string,
    request: ConnectedDeviceActionInvokeRequest,
    auditId?: string,
  ): Promise<T> {
    const requestId = request.idempotencyKey ?? uuidv4();
    this.loggerService.info(`Local agent action dispatched: sessionId=${record.sessionId}, userId=${userId}, action=${request.action}, requestId=${requestId}`);

    try {
      const result = await this.commandRouter.invoke<T>({
        targetId: record.sessionId,
        action: request.action,
        payload: request.payload,
        timeoutMs: request.timeoutMs ?? 100000,
        idempotencyKey: requestId,
        abortSignal: request.signal,
      });
      this.loggerService.info(`Local agent action completed: sessionId=${record.sessionId}, userId=${userId}, action=${request.action}, requestId=${requestId}`);
      await this.auditService?.completeActionAudit(auditId, "success");
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = message.includes("timed") ? "timeout" : "error";
      this.loggerService.warn(`Local agent action failed: sessionId=${record.sessionId}, userId=${userId}, action=${request.action}, requestId=${requestId}, status=${status}`);
      await this.auditService?.completeActionAudit(auditId, status, message);
      throw error;
    }
  }

  private async sendAndAwait<T = any>(
    userId: string,
    action: string,
    payload?: any,
    timeout = 100000,
    deviceId?: string,
  ): Promise<T> {
    // Targeted commands enter the device queue before WebSocket authorization.
    // Carry the same permission for built-in tools through both boundaries.
    return this.invoke<T>(userId, {
      action, payload, timeoutMs: timeout, deviceId,
      requiredPermission: this.permissionForAction(action),
    });
  }

  private async resolveInvocationSession(
    userId: string,
    request: ConnectedDeviceActionInvokeRequest,
  ): Promise<LocalAgentSessionRecord> {
    this.validateInvocationTarget(request);

    if (this.sessionAuthority) {
      return this.resolveDurableInvocationSession(userId, request);
    }

    const targetedRecord = await this.resolveTargetedLocalInvocationSession(
      userId,
      request,
    );
    if (targetedRecord) {
      return targetedRecord;
    }
    if (request.sessionId || request.deviceId) {
      return this.resolveDurableInvocationSession(userId, request);
    }

    const automaticRecord = await this.resolveAutomaticLocalInvocationSession(
      userId,
      request.action,
    );
    return automaticRecord
      ?? this.resolveDurableInvocationSession(userId, request);
  }

  private validateInvocationTarget(
    request: ConnectedDeviceActionInvokeRequest,
  ): void {
    if (request.sessionId && request.deviceId) {
      throw new Error("Specify either sessionId or deviceId, not both");
    }
  }

  private async resolveTargetedLocalInvocationSession(
    userId: string,
    request: ConnectedDeviceActionInvokeRequest,
  ): Promise<LocalAgentSessionRecord | undefined> {
    if (request.sessionId) {
      const record = this.sessionRecords.get(request.sessionId);
      if (record) {
        if (record.userId !== userId) {
          throw new Error(`No local agent session found for session: ${request.sessionId}`);
        }
        if (!await this.commandRouter.isConnected(record.sessionId)) {
          throw new Error(`Local agent session ${record.sessionId} is not connected`);
        }
        return record;
      }
      return undefined;
    }

    if (request.deviceId) {
      return (await this.listConnectedLocalRecords(userId))
        .find(candidate => candidate.deviceId === request.deviceId);
    }

    return undefined;
  }

  private async resolveAutomaticLocalInvocationSession(
    userId: string,
    action: string,
  ): Promise<LocalAgentSessionRecord | undefined> {
    const connectedRecords = await this.listConnectedLocalRecords(userId);
    const eligibleRecords = connectedRecords.filter(record =>
      this.supportsAction(record, action),
    );
    if (eligibleRecords.length === 1) {
      return eligibleRecords[0];
    }
    if (eligibleRecords.length > 1) {
      throw new Error(`Multiple connected devices support action ${action}; specify deviceId`);
    }

    if (connectedRecords.length > 0) {
      throw new Error(`No connected local agent device supports action: ${action}`);
    }

    return undefined;
  }

  private async listConnectedLocalRecords(
    userId: string,
  ): Promise<LocalAgentSessionRecord[]> {
    const candidates = [...this.sessionRecords.values()]
      .filter(candidate =>
        candidate.userId === userId && candidate.status === "connected",
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const connected = await Promise.all(candidates.map(async candidate => ({
      candidate,
      connected: await this.commandRouter.isConnected(candidate.sessionId),
    })));
    return connected
      .filter(item => item.connected)
      .map(item => item.candidate);
  }

  private async resolveDurableInvocationSession(
    userId: string,
    request: ConnectedDeviceActionInvokeRequest,
  ): Promise<LocalAgentSessionRecord> {
    const resolved = await this.sessionAuthority?.resolveInvocationSession({
      userId,
      sessionId: request.sessionId,
      deviceId: request.deviceId,
      action: request.action,
    });
    const record = resolved
      ? this.toLocalAgentSessionRecord(
          resolved,
          this.sessionRecords.get(resolved.sessionId)?.metadata,
        )
      : undefined;
    if (
      !record
      || !this.isSessionConnectable(record)
      || !await this.commandRouter.isConnected(record.sessionId)
    ) {
      if (request.deviceId) {
        throw new Error(`No connected local agent device found for device: ${request.deviceId}`);
      }
      if (request.sessionId) {
        throw new Error(`No local agent session found for session: ${request.sessionId}`);
      }
      throw new Error(`No local agent session for user ${userId}`);
    }
    return record;
  }

  private toLocalAgentSessionRecord(
    session: ConnectedDeviceInvocationSession,
    existingMetadata?: LocalAgentHelloPayload,
  ): LocalAgentSessionRecord {
    const updatedAt = session.updatedAt.toISOString();
    return {
      sessionId: session.sessionId,
      userId: session.userId,
      deviceId: session.deviceId,
      conversationId: session.conversationId,
      label: session.label,
      status: this.toLocalAgentSessionStatus(session.status),
      createdAt: session.createdAt.toISOString(),
      updatedAt,
      expiresAt: (session.expiresAt ?? new Date(
        session.updatedAt.getTime() + this.defaultTimeToLive,
      )).toISOString(),
      metadata: {
        ...existingMetadata,
        permissions: session.permissions,
        supportedActions: session.supportedActions
          ? [...session.supportedActions]
          : undefined,
        actionAvailability: session.actionAvailability
          ? session.actionAvailability.map(entry => ({ ...entry }))
          : undefined,
      },
    };
  }

  private async loadDurableSession(
    sessionId: string,
  ): Promise<LocalAgentSessionRecord | undefined> {
    const session = await this.sessionAuthority?.getInvocationSession(sessionId);
    if (!session) {
      this.invalidateCachedSession(sessionId);
      return undefined;
    }
    const record = this.toLocalAgentSessionRecord(
      session,
      this.sessionRecords.get(sessionId)?.metadata,
    );
    this.sessionRecords.set(sessionId, record, {
      ttl: this.getRemainingTtl(record),
    });
    this.activeSessionByUser.set(record.userId, sessionId, {
      ttl: this.getRemainingTtl(record),
    });
    return record;
  }

  private invalidateCachedSession(sessionId: string): void {
    const cached = this.sessionRecords.get(sessionId);
    this.sessionRecords.delete(sessionId);
    this.sessionWebSocketMap.delete(sessionId);
    if (
      cached
      && this.activeSessionByUser.get(cached.userId) === sessionId
    ) {
      this.activeSessionByUser.delete(cached.userId);
    }
  }

  private isSessionConnectable(record: LocalAgentSessionRecord): boolean {
    return record.status !== "disconnected"
      && new Date(record.expiresAt).getTime() > Date.now();
  }

  private toLocalAgentSessionStatus(status: string): LocalAgentSessionStatus {
    switch (status) {
      case "pending":
      case "connecting":
      case "connected":
      case "disconnected":
        return status;
      default:
        return "disconnected";
    }
  }

  private async closeRoutedSession(
    sessionId: string,
    code: number,
    reason: string,
  ): Promise<void> {
    try {
      await this.commandRouter.close({
        targetId: sessionId,
        code,
        reason,
        timeoutMs: 10_000,
      });
    } catch (error) {
      this.loggerService.warn(
        "[LocalAgentToolService] Routed socket closure was not acknowledged",
        {
          reason: error instanceof Error ? error.name : "UnknownError",
        },
      );
    }
  }

  private permissionForAction(action: string): LocalAgentPermissionCategory {
    if (action.includes("execute_shell_command")) return "shell";
    if (
      action.includes("mouse")
      || action.includes("screenshot")
      || action.includes("display_info")
      || action.includes("type_text")
      || action.includes("keypress")
    ) return "gui";
    if (action.includes("write") || action.includes("delete") || action.includes("move")) return "write";
    return "read";
  }

  private assertPermission(record: LocalAgentSessionRecord, category: LocalAgentPermissionCategory): void {
    const permissions = this.normalizePermissions(record.metadata?.permissions);
    if (!permissions[category]) {
      throw new ToolExecutionFailure(
        "connected_device_permission_denied", false, "not_executed",
        "The device does not allow the permission required for this action.",
      );
    }
  }

  private assertSupportedAction(record: LocalAgentSessionRecord, action: string): void {
    const supportedActions = record.metadata?.supportedActions;
    if (supportedActions?.length && !supportedActions.includes(action)) {
      throw new ToolExecutionFailure(
        "connected_device_action_unsupported", false, "not_executed",
        "The device does not support the requested action. Choose one of its advertised actions.",
      );
    }
  }

  private supportsAction(record: LocalAgentSessionRecord, action: string): boolean {
    const supportedActions = record.metadata?.supportedActions;
    return !supportedActions?.length || supportedActions.includes(action);
  }

  private normalizePermissions(permissions?: Partial<LocalAgentPermissions>): LocalAgentPermissions {
    return {
      read: permissions?.read !== false,
      write: permissions?.write !== false,
      shell: permissions?.shell !== false,
      gui: permissions?.gui !== false,
    };
  }

  private normalizeSupportedActions(actions?: string[]): string[] | undefined {
    if (!actions) {
      return undefined;
    }

    return [...new Set(actions.filter(action => typeof action === "string" && action.trim()).map(action => action.trim()))].sort();
  }

  private normalizeActionDescriptors(
    descriptors?: LocalAgentActionDescriptor[],
    supportedActions?: string[],
  ): LocalAgentActionDescriptor[] | undefined {
    if (!descriptors?.length) {
      return undefined;
    }

    const supported = new Set(this.normalizeSupportedActions(supportedActions) ?? []);
    const normalized = new Map<string, LocalAgentActionDescriptor>();

    for (const descriptor of descriptors) {
      if (!descriptor || typeof descriptor !== "object") continue;
      const action = this.normalizeDescriptorText(descriptor.action, 120);
      const capability = this.normalizeDescriptorText(descriptor.capability, 80);
      const capabilityLabel = this.normalizeDescriptorText(descriptor.capabilityLabel, 120);
      const label = this.normalizeDescriptorText(descriptor.label, 120);
      const kind = descriptor.kind;

      if (!action || !capability || !capabilityLabel || !label) continue;
      if (kind !== "sensor" && kind !== "actuator") continue;
      if (supported.size > 0 && !supported.has(action)) continue;

      const parameters = this.normalizeActionParameters(descriptor.parameters);
      normalized.set(action, { action, capability, capabilityLabel, label, kind, ...(parameters ? { parameters } : {}) });
    }

    const result = [...normalized.values()].sort((a, b) => a.action.localeCompare(b.action));
    return result.length > 0 ? result : undefined;
  }

  private assertActionAvailable(record: LocalAgentSessionRecord, action: string): void {
    const availability = record.metadata?.actionAvailability?.find(entry => entry.action === action);
    if (!availability || availability.status === "available") {
      return;
    }

    throw new ToolExecutionFailure(
      "connected_device_action_unavailable", false, "not_executed",
      deviceActionUnavailableMessage(availability.reason, availability.status),
    );
  }

  private normalizeActionParameters(parameters?: LocalAgentActionParameterDescriptor[]): LocalAgentActionParameterDescriptor[] | undefined {
    if (!parameters?.length) return undefined;
    const seen = new Set<string>();
    const normalized: LocalAgentActionParameterDescriptor[] = [];
    for (const parameter of parameters) {
      if (!parameter || typeof parameter !== "object") continue;
      const name = this.normalizeDescriptorText(parameter.name, 64);
      const label = this.normalizeDescriptorText(parameter.label, 120);
      const type = parameter.type;
      if (!name || !label || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || seen.has(name)) continue;
      if (type !== "string" && type !== "number" && type !== "integer" && type !== "boolean" && type !== "enum") continue;
      const options = this.normalizeActionParameterOptions(parameter);
      if (type === "enum" && !options?.length) continue;
      const defaultValue = this.normalizeActionParameterDefault(parameter, options);
      if (parameter.defaultValue !== undefined && defaultValue === undefined) continue;
      seen.add(name);
      normalized.push({
        name,
        label,
        type,
        ...(parameter.required === undefined ? {} : { required: Boolean(parameter.required) }),
        ...(parameter.description ? { description: parameter.description.trim().slice(0, 240) } : {}),
        ...(defaultValue === undefined ? {} : { defaultValue }),
        ...(Number.isFinite(parameter.min) ? { min: parameter.min } : {}),
        ...(Number.isFinite(parameter.max) ? { max: parameter.max } : {}),
        ...(Number.isFinite(parameter.step) ? { step: parameter.step } : {}),
        ...(parameter.unit ? { unit: parameter.unit.trim().slice(0, 24) } : {}),
        ...(options ? { options } : {}),
        ...(parameter.advanced === undefined ? {} : { advanced: Boolean(parameter.advanced) }),
      });
    }
    return normalized.length > 0 ? normalized : undefined;
  }

  private normalizeActionParameterOptions(parameter: LocalAgentActionParameterDescriptor): LocalAgentActionParameterOption[] | undefined {
    if (parameter.type !== "enum" || !parameter.options?.length) return undefined;
    const options = parameter.options
      .map(option => {
        const label = this.normalizeDescriptorText(option.label, 120);
        if (!label || !this.isActionParameterValue(option.value)) return undefined;
        return { label, value: option.value };
      })
      .filter((option): option is LocalAgentActionParameterOption => Boolean(option));
    return options.length > 0 ? options : undefined;
  }

  private normalizeActionParameterDefault(
    parameter: LocalAgentActionParameterDescriptor,
    options?: LocalAgentActionParameterOption[],
  ): LocalAgentActionParameterValue | undefined {
    const value = parameter.defaultValue;
    if (value === undefined || !this.isActionParameterValue(value)) return undefined;
    if (parameter.type === "enum") return options?.some(option => option.value === value) ? value : undefined;
    if (parameter.type === "integer") return typeof value === "number" && Number.isInteger(value) ? value : undefined;
    if (parameter.type === "number") return typeof value === "number" ? value : undefined;
    if (parameter.type === "boolean") return typeof value === "boolean" ? value : undefined;
    return typeof value === "string" ? value : undefined;
  }

  private isActionParameterValue(value: unknown): value is LocalAgentActionParameterValue {
    return typeof value === "string"
      || typeof value === "boolean"
      || typeof value === "number" && Number.isFinite(value);
  }

  private normalizeEventDescriptors(
    descriptors?: LocalAgentEventDescriptor[],
    supportedEvents?: string[],
  ): LocalAgentEventDescriptor[] | undefined {
    if (!descriptors?.length) {
      return undefined;
    }

    const supported = new Set(this.normalizeSupportedActions(supportedEvents) ?? []);
    const normalized = new Map<string, LocalAgentEventDescriptor>();

    for (const descriptor of descriptors) {
      const normalizedDescriptor = this.normalizeEventDescriptor(descriptor, supported);
      if (normalizedDescriptor) normalized.set(normalizedDescriptor.event, normalizedDescriptor);
    }

    const result = [...normalized.values()].sort((a, b) => a.event.localeCompare(b.event));
    return result.length > 0 ? result : undefined;
  }

  private normalizeEventDescriptor(
    descriptor: LocalAgentEventDescriptor,
    supported: ReadonlySet<string>,
  ): LocalAgentEventDescriptor | undefined {
    if (!descriptor || typeof descriptor !== "object") return undefined;
    const event = this.normalizeDescriptorText(descriptor.event, 160);
    const capability = this.normalizeDescriptorText(descriptor.capability, 80);
    const capabilityLabel = this.normalizeDescriptorText(descriptor.capabilityLabel, 120);
    const label = this.normalizeDescriptorText(descriptor.label, 120);
    if (!event || !capability || !capabilityLabel || !label) return undefined;
    if (supported.size > 0 && !supported.has(event)) return undefined;
    const delivery = this.normalizeEventDelivery(descriptor.delivery);
    return {
      event,
      capability,
      capabilityLabel,
      label,
      ...(delivery ? { delivery } : {}),
    };
  }

  private normalizeEventDelivery(
    delivery: LocalAgentEventDescriptor["delivery"],
  ): LocalAgentEventDescriptor["delivery"] | undefined {
    const mode = delivery?.mode;
    if (mode === "best_effort") return { mode };
    if (mode !== "latest_state" && mode !== "durable_event") return undefined;
    const maximumAgeMs = delivery?.maximumAgeMs;
    if (!Number.isInteger(maximumAgeMs)) return undefined;
    if ((maximumAgeMs as number) < 1_000 || (maximumAgeMs as number) > 24 * 60 * 60 * 1_000) return undefined;
    return { mode, maximumAgeMs };
  }

  private normalizeActionAvailability(
    availability?: LocalAgentActionAvailability[],
    supportedActions?: string[],
    actionDescriptors?: LocalAgentActionDescriptor[],
  ): LocalAgentActionAvailability[] | undefined {
    if (!availability?.length) {
      return undefined;
    }

    const supported = new Set(this.normalizeSupportedActions(supportedActions) ?? []);
    for (const descriptor of this.normalizeActionDescriptors(actionDescriptors, supportedActions) ?? []) {
      supported.add(descriptor.action);
    }

    const now = new Date();
    const normalized = new Map<string, LocalAgentActionAvailability>();
    for (const entry of availability.slice(0, 100)) {
      const action = this.normalizeDescriptorText(entry?.action, 120);
      if (!action) continue;
      if (supported.size > 0 && !supported.has(action)) continue;
      const status = entry.status === "unavailable" || entry.status === "degraded" ? entry.status : "available";
      const componentId = this.normalizeDescriptorText(entry.componentId, 80);
      const reason = this.normalizeDescriptorText(entry.reason, 200);
      const updatedAt = this.normalizeAvailabilityTimestamp(entry.updatedAt, now);
      normalized.set(action, {
        action,
        status,
        ...(componentId ? { componentId } : {}),
        ...(reason ? { reason } : {}),
        updatedAt,
      });
    }

    const result = [...normalized.values()].sort((a, b) => a.action.localeCompare(b.action));
    return result.length ? result : undefined;
  }

  private normalizeAvailabilityTimestamp(value: unknown, fallback: Date): string {
    if (typeof value !== "string") {
      return fallback.toISOString();
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return fallback.toISOString();
    }
    return new Date(Math.min(parsed.getTime(), fallback.getTime() + 5 * 60 * 1000)).toISOString();
  }

  private normalizeDescriptorText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed.slice(0, maxLength);
  }

  private requireSessionRecord(sessionId: string): LocalAgentSessionRecord {
    const record = this.sessionRecords.get(sessionId);
    if (!record) {
      throw new Error(`No local agent session found for session: ${sessionId}`);
    }
    return record;
  }

  private updateSessionRecord(sessionId: string, changes: Partial<LocalAgentSessionRecord>): LocalAgentSessionRecord {
    const record = this.requireSessionRecord(sessionId);
    const updated = {
      ...record,
      ...changes,
    };
    this.sessionRecords.set(sessionId, updated, { ttl: this.getRemainingTtl(record) });
    return updated;
  }

  private getRemainingTtl(record: LocalAgentSessionRecord): number {
    return Math.max(new Date(record.expiresAt).getTime() - Date.now(), 1);
  }

  private resolveTtl(expiresInMinutes?: number): number {
    if (!expiresInMinutes || expiresInMinutes <= 0) {
      return this.defaultTimeToLive;
    }

    return Math.min(expiresInMinutes * 60 * 1000, this.defaultTimeToLive);
  }

  private requireUserId(userId: string | undefined, action: string): void {
    if (!userId) {
      throw new Error(`User ID is required to ${action}`);
    }
  }

  private assertRuntimeBinding(
    previous: LocalAgentRuntimeMetadata | undefined,
    current: LocalAgentRuntimeMetadata | undefined,
  ): void {
    if (!previous) {
      return;
    }
    if (
      previous.name !== current?.name
      || previous.instance !== current?.instance
      || previous.executionIdentity !== current?.executionIdentity
    ) {
      throw new Error("Connected device runtime binding does not match its credential");
    }
  }

  private buildTargetSummary(action: string, payload: any, deviceId?: string): string | undefined {
    const prefix = deviceId ? `deviceId=${deviceId}` : undefined;
    if (!payload || typeof payload !== "object") {
      return prefix;
    }

    const detail = (() => {
      if (typeof payload.path === "string") return `path=${payload.path}`;
      if (typeof payload.sourcePath === "string" || typeof payload.destinationPath === "string") {
        return `sourcePath=${payload.sourcePath ?? ""}; destinationPath=${payload.destinationPath ?? ""}`;
      }
      if (typeof payload.displayId === "string") return `displayId=${payload.displayId}`;
      if (typeof payload.x === "number" && typeof payload.y === "number") return `x=${payload.x}; y=${payload.y}`;
      if (action.includes("execute_shell_command")) return "shell command";
      return undefined;
    })();
    return [prefix, detail].filter(Boolean).join("; ") || undefined;
  }

  toSessionView(record: LocalAgentSessionRecord): LocalAgentSessionView {
    const { userId: _userId, ...view } = record;
    return view;
  }
}
