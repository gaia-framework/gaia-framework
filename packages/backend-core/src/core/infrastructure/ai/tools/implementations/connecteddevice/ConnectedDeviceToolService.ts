import { createHash } from "node:crypto";
import { inject, injectable } from "inversify";
import { z } from "zod";
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import { ConnectedDeviceAppService } from "../../../../../../modules/devices/application/services/ConnectedDeviceAppService.js";
import {
  ConnectedDevice,
  ConnectedDeviceEvent,
  ConnectedDeviceEventWatcher,
} from "../../../../../../modules/devices/domain/entities/ConnectedDevice.js";
import { DeviceTypes } from "../../../../../../modules/devices/infrastructure/di/types.js";
import { ConnectedDeviceActionsService } from "../../../../../../shared/application/services/devices/ConnectedDeviceActionsService.js";
import { SharedTypes } from "../../../../../../shared/di/types.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { deviceActionUnavailableMessage } from "../../executors/AppErrorToolFailure.js";
import type { RealtimeMediaAppService } from "../../../../../../modules/realtime-media/application/services/RealtimeMediaAppService.js";
import { RealtimeMediaTypes } from "../../../../../../modules/realtime-media/infrastructure/di/types.js";
import type { RealtimeMediaAnalysis, RealtimeMediaRecording, RealtimeMediaSession } from "../../../../../../modules/realtime-media/domain/entities/RealtimeMedia.js";

const deviceIdSchema = z.string().uuid();
const mediaSourceIdSchema = z.string().trim().min(1).max(128);
const mediaProfileIdSchema = z.string().trim().min(1).max(128);
const resourceIdSchema = z.string().uuid();
const startStreamArgsSchema = z.object({
  deviceId: deviceIdSchema,
  sourceId: mediaSourceIdSchema,
  profileId: mediaProfileIdSchema,
  maximumSeconds: z.number().int().min(30).max(86_400).optional(),
}).strict();
const sessionArgsSchema = z.object({ sessionId: resourceIdSchema }).strict();
const recordingArgsSchema = z.object({ recordingId: resourceIdSchema }).strict();
const analysisArgsSchema = z.object({ analysisId: resourceIdSchema }).strict();
const startRecordingArgsSchema = z.object({
  sessionId: resourceIdSchema,
  durationSeconds: z.number().int().min(5).max(86_400).optional().default(60),
}).strict();
const analyzeStreamArgsSchema = z.object({
  sessionId: resourceIdSchema,
  prompt: z.string().trim().min(1).max(8_000),
  frameCount: z.number().int().min(1).max(5).optional(),
  retainEvidence: z.boolean().optional(),
}).strict();

@injectable()
export class ConnectedDeviceToolService {
  constructor(
    @inject(DeviceTypes.ConnectedDeviceAppService)
    private readonly connectedDeviceAppService: ConnectedDeviceAppService,
    @inject(SharedTypes.ConnectedDeviceActionsService)
    private readonly connectedDeviceActions: ConnectedDeviceActionsService,
    @inject(RealtimeMediaTypes.AppService)
    private readonly realtimeMedia: RealtimeMediaAppService,
  ) {}

  async listDevices(userId: string, args: { includeRevoked?: boolean } = {}) {
    const devices = await this.connectedDeviceAppService.listDevices(userId);
    return {
      devices: devices
        .filter(device => args.includeRevoked === true || device.status !== "revoked")
        .map(device => this.toDeviceView(device)),
    };
  }

  async listEvents(userId: string, args: { deviceId?: string; eventType?: string; limit?: number } = {}) {
    const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(Number(args.limit), 100)) : 20;

    if (args.deviceId) {
      return {
        events: (await this.connectedDeviceAppService.listEvents(userId, args.deviceId, {
          limit,
          eventType: args.eventType,
        })).map(event => this.toEventView(event)),
      };
    }

    return {
      events: (await this.connectedDeviceAppService.listUserEvents(userId, {
        limit,
        eventType: args.eventType,
      })).map(event => this.toEventView(event)),
    };
  }

  async listEventRules(userId: string, args: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number } = {}) {
    const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(Number(args.limit), 100)) : 20;
    return {
      rules: (await this.connectedDeviceAppService.listEventRules(userId, {
        deviceId: args.deviceId,
        eventType: args.eventType,
        enabled: args.enabled,
        limit,
      })).map(rule => this.toRuleView(rule)),
    };
  }

  async invokeAction(
    userId: string,
    args: { deviceId?: string; action?: string; payload?: unknown; requiredPermission?: string; timeoutMs?: number } = {},
  ) {
    if (!args.deviceId) {
      throw new AppError(400, "Connected device id is required", { code: "connected_device_action_device_required" });
    }
    if (!args.action?.trim()) {
      throw new AppError(400, "Connected device action is required", { code: "connected_device_action_invalid" });
    }

    const requiredPermission = args.requiredPermission ?? "write";
    if (requiredPermission !== "read" && requiredPermission !== "write") {
      throw new AppError(400, "Generic connected-device action tool only supports read or write permissions", {
        code: "connected_device_action_permission_unsupported",
      });
    }

    const device = await this.connectedDeviceAppService.getDevice(userId, args.deviceId);
    if (device.status === "revoked") {
      throw new AppError(409, "Connected device is revoked", { code: "connected_device_revoked" });
    }
    this.assertActionAdvertised(device, args.action.trim());

    const result = await this.connectedDeviceActions.invoke(userId, {
      deviceId: device.id,
      action: args.action.trim(),
      payload: args.payload,
      requiredPermission,
      timeoutMs: Number.isFinite(args.timeoutMs) ? Number(args.timeoutMs) : undefined,
    });

    return {
      deviceId: device.id,
      deviceLabel: device.label,
      deviceName: device.deviceName,
      action: args.action.trim(),
      result,
    };
  }

  async createEventRule(userId: string, args: any, conversationId?: string) {
    const effects = this.withConversationContext(args.effects, conversationId);
    const rule = await this.connectedDeviceAppService.createEventRule(
      userId,
      this.toEventRuleInput(args, effects, conversationId),
    );
    return { rule: this.toRuleView(rule) };
  }

  async updateEventRule(userId: string, args: any, conversationId?: string) {
    const effects = args.effects ? this.withConversationContext(args.effects, conversationId) : undefined;
    const rule = await this.connectedDeviceAppService.updateEventRule(
      userId,
      args.ruleId,
      this.toEventRuleInput(args, effects, conversationId),
    );
    return { rule: this.toRuleView(rule) };
  }

  private toEventRuleInput(args: any, effects: any[] | undefined, conversationId?: string) {
    return {
      name: args.name,
      enabled: args.enabled,
      deviceId: args.deviceId,
      eventType: args.eventType,
      condition: args.condition,
      cooldownSeconds: args.cooldownSeconds,
      failureBackoffSeconds: args.failureBackoffSeconds,
      hourlyAttemptLimit: args.hourlyAttemptLimit,
      effects,
      originConversationId: this.hasOriginConversationEffect(effects) ? conversationId : args.originConversationId,
    };
  }

  async deleteEventRule(userId: string, args: { ruleId: string }) {
    await this.connectedDeviceAppService.deleteEventRule(userId, args.ruleId);
    return { deleted: true };
  }

  async startRealtimeMedia(userId: string, args: unknown, context?: ToolExecutionContext) {
    const input = parseCameraArgs(startStreamArgsSchema, args);
    const session = await this.realtimeMedia.createSession(userId, {
      deviceId: input.deviceId,
      sourceId: input.sourceId,
      profileId: input.profileId,
      maximumSeconds: input.maximumSeconds,
      idempotencyKey: operationIdempotencyKey(userId, input, context),
    });
    return { session: this.toSessionView(session) };
  }

  async stopRealtimeMedia(userId: string, args: unknown) {
    const input = parseCameraArgs(sessionArgsSchema, args);
    return { session: this.toSessionView(await this.realtimeMedia.stopSession(userId, input.sessionId)) };
  }

  async startRealtimeMediaRecording(userId: string, args: unknown, context?: ToolExecutionContext) {
    const input = parseCameraArgs(startRecordingArgsSchema, args);
    const recording = await this.realtimeMedia.startRecording(userId, input.sessionId, {
      durationSeconds: input.durationSeconds,
      idempotencyKey: operationIdempotencyKey(userId, input, context),
    });
    return { recording: this.toRecordingView(recording) };
  }

  async stopRealtimeMediaRecording(userId: string, args: unknown) {
    const input = parseCameraArgs(recordingArgsSchema, args);
    return { recording: this.toRecordingView(await this.realtimeMedia.stopRecording(userId, input.recordingId)) };
  }

  async captureRealtimeMediaFrame(userId: string, args: unknown, context?: ToolExecutionContext) {
    const input = parseCameraArgs(sessionArgsSchema, args);
    const snapshot = await this.realtimeMedia.captureSnapshot(userId, input.sessionId, {
      idempotencyKey: operationIdempotencyKey(userId, input, context),
    });
    return { sessionId: input.sessionId, media: snapshot };
  }

  async analyzeRealtimeMedia(userId: string, args: unknown, context?: ToolExecutionContext) {
    const input = parseCameraArgs(analyzeStreamArgsSchema, args);
    const analysis = await this.realtimeMedia.requestAnalysis(userId, input.sessionId, {
      prompt: input.prompt,
      frameCount: input.frameCount,
      retainEvidence: input.retainEvidence,
      idempotencyKey: operationIdempotencyKey(userId, input, context),
    });
    return { analysis: this.toAnalysisView(analysis) };
  }

  async getRealtimeMediaRecording(userId: string, args: unknown) {
    const input = parseCameraArgs(recordingArgsSchema, args);
    return { recording: this.toRecordingView(await this.realtimeMedia.getRecording(userId, input.recordingId)) };
  }

  async getRealtimeMediaAnalysis(userId: string, args: unknown) {
    const input = parseCameraArgs(analysisArgsSchema, args);
    return { analysis: this.toAnalysisView(await this.realtimeMedia.getAnalysis(userId, input.analysisId)) };
  }

  private toSessionView(session: RealtimeMediaSession) {
    return {
      sessionId: session.id,
      deviceId: session.deviceId,
      sourceId: session.sourceId,
      profileId: session.profileId,
      state: session.state,
      leaseExpiresAt: session.leaseExpiresAt,
      maximumEndsAt: session.maximumEndsAt,
      failureCode: session.failureCode ?? null,
    };
  }

  private toRecordingView(recording: RealtimeMediaRecording) {
    return {
      recordingId: recording.id,
      sessionId: recording.sessionId,
      state: recording.state,
      expiresAt: recording.expiresAt,
      mediaId: recording.mediaId ?? null,
      failureCode: recording.failureCode ?? null,
      interrupted: recording.interrupted,
    };
  }

  private toAnalysisView(analysis: RealtimeMediaAnalysis) {
    return {
      analysisId: analysis.id,
      sessionId: analysis.sessionId,
      state: analysis.state,
      conversationId: analysis.conversationId ?? null,
      runId: analysis.runId ?? null,
      frameCount: analysis.frameCount,
      retainEvidence: analysis.retainEvidence,
      failureCode: analysis.failureCode ?? null,
    };
  }

  private toDeviceView(device: ConnectedDevice & { latestConnection?: unknown }) {
    return {
      deviceId: device.id,
      label: device.label,
      deviceName: device.deviceName,
      deviceKind: device.deviceKind,
      platform: device.platform,
      status: device.status,
      supportedActions: device.supportedActions ?? [],
      actionDescriptors: device.actionDescriptors ?? [],
      actionAvailability: (device.actionAvailability ?? []).map(entry => ({
        action: entry.action,
        status: entry.status,
        ...(entry.status === "available" ? {} : {
          message: deviceActionUnavailableMessage(entry.reason, entry.status),
        }),
      })),
      supportedEvents: device.supportedEvents ?? [],
      eventDescriptors: device.eventDescriptors ?? [],
      realtimeMediaSources: device.realtimeMediaSources ?? [],
      lastSeenAt: device.lastSeenAt,
    };
  }

  private toEventView(event: ConnectedDeviceEvent) {
    return {
      id: event.id,
      deviceId: event.deviceId,
      eventType: event.eventType,
      payload: event.payload,
      severity: event.severity,
      occurredAt: event.occurredAt,
      receivedAt: event.receivedAt,
    };
  }

  private toRuleView(rule: ConnectedDeviceEventWatcher) {
    return {
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      deviceId: rule.rule.deviceId,
      eventType: rule.rule.eventType,
      condition: rule.rule.condition,
      cooldownSeconds: rule.rule.cooldownSeconds,
      failureBackoffSeconds: rule.rule.failureBackoffSeconds,
      hourlyAttemptLimit: rule.rule.hourlyAttemptLimit,
      effects: rule.rule.effects,
      originConversationId: rule.rule.originConversationId,
      targetConversationId: rule.targetConversationId,
      lastAttemptedAt: rule.lastAttemptedAt,
      lastTriggeredAt: rule.lastTriggeredAt,
      lastErrorAt: rule.lastErrorAt,
      lastMatchedEventId: rule.lastMatchedEventId,
      attemptCount: rule.attemptCount,
      triggerCount: rule.triggerCount,
      lastError: rule.lastError,
      createdAt: rule.createdAt,
      updatedAt: rule.updatedAt,
    };
  }

  private withConversationContext(effects: any[] | undefined, conversationId?: string) {
    if (!effects?.some(effect => effect?.delivery === "origin_conversation")) return effects;
    if (!conversationId) {
      throw new Error("Origin conversation device rules can only be created from an active conversation");
    }
    return effects;
  }

  private hasOriginConversationEffect(effects: any[] | undefined) {
    return effects?.some(effect => effect?.delivery === "origin_conversation") === true;
  }

  private assertActionAdvertised(device: ConnectedDevice, action: string): void {
    const advertisedActions = new Set<string>([
      ...(device.supportedActions ?? []),
      ...(device.actionDescriptors ?? []).map(descriptor => descriptor.action),
    ].filter(Boolean));

    if (advertisedActions.has(action)) {
      return;
    }

    throw new AppError(400, "Connected device action is not advertised by this device", {
      code: "connected_device_action_unsupported",
    });
  }
}

function parseCameraArgs<T extends z.ZodType>(schema: T, args: unknown): z.infer<T> {
  const result = schema.safeParse(args);
  if (result.success) return result.data;
  throw new AppError(400, "Connected-device camera arguments are invalid", {
    code: "connected_device_camera_arguments_invalid",
    cause: result.error,
  });
}

function operationIdempotencyKey(userId: string, args: unknown, context?: ToolExecutionContext): string {
  const providerToolCallId = context?.invocation?.providerToolCallId?.trim();
  if (!providerToolCallId || !context?.invocation?.functionName) {
    throw new AppError(409, "Camera tool execution identity is unavailable", {
      code: "camera_tool_execution_identity_unavailable",
    });
  }
  const hash = createHash("sha256").update(canonicalJson({
    userId,
    runId: context.runId ?? context.conversation?.id ?? "direct",
    providerToolCallId,
    functionName: context.invocation.functionName,
    args,
  })).digest("hex");
  return `tool:${hash}`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalJson(nested)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
