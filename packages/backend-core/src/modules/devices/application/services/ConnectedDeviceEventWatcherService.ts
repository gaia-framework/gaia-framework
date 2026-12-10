import { inject, injectable, optional } from "inversify";
import { v4 as uuidv4 } from "uuid";
import { ContentItem, Message } from "../../../../core/domain/models/messages/Message.js";
import { MediaAppService } from "../../../../core/application/services/media/MediaAppService.js";
import { ConversationAppService } from "../../../../core/application/services/conversations/ConversationAppService.js";
import { MessageRepository } from "../../../../core/domain/ports/repositories/conversations/MessageRepository.js";
import { ConversationActivityService } from "../../../../core/domain/services/conversations/ConversationActivityService.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { NotificationAppService } from "../../../../shared/application/services/notifications/NotificationAppService.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import {
  CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT,
  ConnectedDevice,
  ConnectedDeviceEvent,
  ConnectedDeviceEventRule,
  ConnectedDeviceEventRuleCondition,
  ConnectedDeviceEventRuleDelivery,
  ConnectedDeviceEventRuleEffect,
  ConnectedDeviceEventRuleInvokeDeviceActionEffect,
  ConnectedDeviceEventRuleRealtimeMediaEffect,
  ConnectedDeviceEventRuleRunAiEffect,
  ConnectedDeviceEventWatcher,
  ConnectedDeviceEventWatcherEffectExecution,
  ConnectedDeviceEventWatcherExecution,
  ConnectedDeviceEventWatcherExecutionStatus,
  ConnectedDevicePermissionCategory,
} from "../../domain/entities/ConnectedDevice.js";
import { ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { ConnectedDeviceRuleActionInvoker } from "../ports/services/ConnectedDeviceRuleActionInvoker.js";
import { ConnectedDeviceRuleRunDispatcher } from "../ports/services/ConnectedDeviceRuleRunDispatcher.js";
import { ConnectedDeviceRuleModelProvider } from "../ports/services/ConnectedDeviceRuleModelProvider.js";
import { DeviceTypes } from "../../infrastructure/di/types.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import type { RealtimeMediaRuleEffectHandler } from "../../../../shared/application/services/media/RealtimeMediaRuleEffectBridge.js";

export interface UpsertConnectedDeviceEventRuleInput {
  name?: string;
  enabled?: boolean;
  deviceId?: string | null;
  eventType?: string;
  condition?: ConnectedDeviceEventRuleCondition | null;
  cooldownSeconds?: number;
  failureBackoffSeconds?: number;
  hourlyAttemptLimit?: number;
  effects?: ConnectedDeviceEventRuleEffect[];
  originConversationId?: string | null;
}

interface EffectExecutionResult {
  execution: ConnectedDeviceEventWatcherEffectExecution;
  targetConversationId?: string | null;
}

interface WatcherEffectsOutcome {
  targetConversationId?: string | null;
  requiredError: string | null;
  optionalError: string | null;
}

@injectable()
export class ConnectedDeviceEventWatcherService {
  private static readonly DEFAULT_COOLDOWN_SECONDS = 300;
  private static readonly MIN_RUN_AI_COOLDOWN_SECONDS = 30;
  private static readonly MIN_INVOKE_ACTION_COOLDOWN_SECONDS = 5;
  private static readonly DEFAULT_INVOKE_ACTION_COOLDOWN_SECONDS = 5;
  private static readonly DEFAULT_FAILURE_BACKOFF_SECONDS = 60;
  private static readonly MIN_RUN_AI_FAILURE_BACKOFF_SECONDS = 60;
  private static readonly DEFAULT_HOURLY_ATTEMPT_LIMIT = 12;
  private static readonly MAX_EFFECT_DELAY_SECONDS = 300;
  private static readonly MAX_EFFECT_PAYLOAD_BYTES = 16 * 1024;

  constructor(
    @inject(DeviceTypes.ConnectedDeviceRepository)
    private readonly repository: ConnectedDeviceRepository,
    @inject(SharedTypes.NotificationAppService)
    private readonly notificationAppService: NotificationAppService,
    @inject(CoreTypes.ConversationAppService)
    private readonly conversationAppService: ConversationAppService,
    @inject(CoreTypes.MessageRepository)
    private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.ConversationActivityService)
    private readonly conversationActivityService: ConversationActivityService,
    @inject(CoreTypes.MediaAppService)
    private readonly mediaAppService: MediaAppService,
    @inject(DeviceTypes.ConnectedDeviceRuleRunDispatcher)
    private readonly ruleRunDispatcher: ConnectedDeviceRuleRunDispatcher,
    @inject(DeviceTypes.ConnectedDeviceRuleModelProvider)
    private readonly ruleModelProvider: ConnectedDeviceRuleModelProvider,
    @inject(DeviceTypes.ConnectedDeviceRuleActionInvoker)
    private readonly actionInvoker: ConnectedDeviceRuleActionInvoker,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) @optional()
    private readonly metricsService?: MetricsService,
    @inject(SharedTypes.RealtimeMediaRuleEffectBridge) @optional()
    private readonly realtimeMediaRuleEffects?: RealtimeMediaRuleEffectHandler,
  ) {}

  async createRule(userId: string, input: UpsertConnectedDeviceEventRuleInput, managementScope?: ConnectedDeviceEventWatcher["managementScope"], reservedId?: string): Promise<ConnectedDeviceEventWatcher> {
    const now = new Date();
    const rule = await this.normalizeRule(userId, input);
    const watcher: ConnectedDeviceEventWatcher = {
      id: reservedId ?? uuidv4(),
      userId,
      ...(managementScope ? { managementScope } : {}),
      name: this.normalizeName(input.name),
      enabled: input.enabled ?? true,
      rule,
      attemptCount: 0,
      triggerCount: 0,
      admissionVersion: 0,
      createdAt: now,
      updatedAt: now,
    };

    return this.repository.createEventWatcher(watcher);
  }

  async updateRule(userId: string, ruleId: string, input: UpsertConnectedDeviceEventRuleInput): Promise<ConnectedDeviceEventWatcher> {
    const existing = await this.requireRule(userId, ruleId);
    const rule = await this.normalizeRule(userId, input, existing.rule);
    const changes: Partial<ConnectedDeviceEventWatcher> = {
      rule,
      updatedAt: new Date(),
    };

    if (input.name !== undefined) changes.name = this.normalizeName(input.name);
    if (input.enabled !== undefined) changes.enabled = input.enabled;
    changes.lastError = null;
    changes.lastErrorAt = null;

    const updated = await this.repository.updateEventWatcher(userId, ruleId, changes);
    if (!updated) {
      throw new AppError(404, "Connected device rule not found", { code: "connected_device_rule_not_found" });
    }
    return updated;
  }

  async deleteRule(userId: string, ruleId: string): Promise<void> {
    await this.requireRule(userId, ruleId);
    await this.repository.deleteEventWatcher(userId, ruleId);
  }

  listRules(userId: string, options: { deviceId?: string; eventType?: string; enabled?: boolean; limit?: number; offset?: number } = {}): Promise<ConnectedDeviceEventWatcher[]> {
    return this.repository.listEventWatchers(userId, options);
  }

  async evaluateEvent(
    event: ConnectedDeviceEvent,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const watchers = await this.repository.listEventWatchersForEvent(event.userId, event.eventType, event.deviceId);
    const failures: unknown[] = [];
    for (const watcher of watchers) {
      abortSignal?.throwIfAborted();
      await this.evaluateWatcher(watcher, event, abortSignal).catch(error => {
        failures.push(error);
        this.loggerService.warn("[ConnectedDeviceEventWatcherService] Failed to evaluate device rule", {
          reason: error instanceof Error ? error.name : "UnknownError",
        });
      });
    }
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        "One or more connected-device rules could not be evaluated",
      );
    }
  }

  async disableRulesForDevice(userId: string, deviceId: string, reason: string): Promise<void> {
    await this.repository.disableEventWatchersForDevice(userId, deviceId, this.sanitizeError(reason));
  }

  private async evaluateWatcher(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    abortSignal?.throwIfAborted();
    if (!this.matchesCondition(watcher.rule.condition, event)) return;

    const parentExecution = await this.claimWatcherExecution(watcher, event);
    if (!parentExecution) return;

    const outcome = await this.executeWatcherEffects(
      watcher,
      event,
      parentExecution.id,
      abortSignal,
    );
    await this.recordWatcherOutcome(
      watcher,
      event,
      parentExecution,
      outcome,
    );
  }

  private async claimWatcherExecution(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
  ): Promise<ConnectedDeviceEventWatcherExecution | null> {
    const attemptedAt = new Date();
    const candidate: ConnectedDeviceEventWatcherExecution = {
      id: uuidv4(),
      userId: watcher.userId,
      watcherId: watcher.id,
      eventId: event.id,
      deviceId: event.deviceId,
      status: "pending",
      createdAt: attemptedAt,
    };
    const reservation = await this.repository.reserveEventWatcherExecution({
      watcher,
      execution: candidate,
      admittedAt: attemptedAt,
    });
    if (!reservation.claimed) {
      if (reservation.reason === "hourly_limit") {
        await this.repository.updateEventWatcher(watcher.userId, watcher.id, {
          lastError: "Hourly rule attempt limit reached",
          updatedAt: attemptedAt,
        });
      }
      this.metricsService?.incrementCounter("connected_device_watcher_admission_total", 1, {
        outcome: reservation.reason ?? "rejected",
      });
      return null;
    }
    this.metricsService?.incrementCounter("connected_device_watcher_admission_total", 1, {
      outcome: "claimed",
    });
    return reservation.execution ?? candidate;
  }

  private async executeWatcherEffects(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    executionId: string,
    abortSignal?: AbortSignal,
  ): Promise<WatcherEffectsOutcome> {
    let targetConversationId: string | null | undefined = watcher.targetConversationId;
    let requiredError: string | null = null;
    let optionalError: string | null = null;

    for (const effect of watcher.rule.effects.filter(candidate => candidate.enabled)) {
      abortSignal?.throwIfAborted();
      const watcherForEffect = { ...watcher, targetConversationId };
      const result = await this.executeEffect(
        watcherForEffect,
        event,
        executionId,
        effect,
        abortSignal,
      );
      if (result.targetConversationId !== undefined) {
        targetConversationId = result.targetConversationId;
      }
      if (
        result.execution.status === "error"
        || result.execution.status === "outcome_unknown"
      ) {
        if (effect.required && !requiredError) {
          requiredError = result.execution.error ?? "Required rule effect failed";
        } else if (!effect.required && !optionalError) {
          optionalError = result.execution.error ?? "Optional rule effect failed";
        }
      }
      if (requiredError) break;
    }

    return { targetConversationId, requiredError, optionalError };
  }

  private async recordWatcherOutcome(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    parentExecution: ConnectedDeviceEventWatcherExecution,
    outcome: WatcherEffectsOutcome,
  ): Promise<void> {
    const attemptedAt = parentExecution.createdAt;
    parentExecution.status = this.resolveExecutionStatus(
      outcome.requiredError,
      outcome.optionalError,
    );
    parentExecution.error = outcome.requiredError ?? outcome.optionalError;

    await this.repository.updateEventWatcherExecution(parentExecution.id, {
      status: parentExecution.status,
      error: parentExecution.error,
    });
    if (parentExecution.status === "success") {
      await this.repository.recordEventWatcherSuccess(watcher.userId, watcher.id, {
        lastAttemptedAt: attemptedAt,
        lastTriggeredAt: event.receivedAt,
        lastMatchedEventId: event.id,
        targetConversationId: outcome.targetConversationId,
        updatedAt: new Date(),
      });
      return;
    }

    await this.repository.recordEventWatcherError(watcher.userId, watcher.id, {
      lastAttemptedAt: attemptedAt,
      lastErrorAt: attemptedAt,
      lastError: this.sanitizeError(parentExecution.error ?? "Device rule effect failed"),
      updatedAt: new Date(),
    });
  }

  private resolveExecutionStatus(requiredError: string | null, optionalError: string | null): ConnectedDeviceEventWatcherExecutionStatus {
    if (requiredError) return "error";
    if (optionalError) return "partial";
    return "success";
  }

  private async executeEffect(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    executionId: string,
    effect: ConnectedDeviceEventRuleEffect,
    abortSignal?: AbortSignal,
  ): Promise<EffectExecutionResult> {
    if (effect.delaySeconds && effect.delaySeconds > 0) {
      this.loggerService.debug("[ConnectedDeviceEventWatcherService] Delaying device rule effect", {
        effectType: effect.type,
        delaySeconds: effect.delaySeconds,
      });
    }
    await this.delayEffect(effect.delaySeconds, abortSignal);
    abortSignal?.throwIfAborted();
    const startedAt = new Date();
    const effectExecution: ConnectedDeviceEventWatcherEffectExecution = {
      id: uuidv4(),
      userId: watcher.userId,
      executionId,
      watcherId: watcher.id,
      eventId: event.id,
      deviceId: event.deviceId,
      effectId: effect.id,
      effectType: effect.type,
      status: "pending",
      startedAt,
    };
    const claim = await this.repository.claimEventWatcherEffectExecution(
      effectExecution,
    );
    if (!claim.claimed) return this.resolveExistingEffectExecution(claim.execution);
    this.metricsService?.incrementCounter(
      "connected_device_rule_effect_claims_total",
      1,
      { outcome: "claimed" },
    );

    try {
      const targetConversationId = await this.performEffect(
        watcher,
        event,
        effect,
        effectExecution,
        abortSignal,
      );

      effectExecution.status = "success";
      effectExecution.completedAt = new Date();
      const completed = await this.repository.updateEventWatcherEffectExecution(
        effectExecution.id,
        effectExecution,
      );
      this.metricsService?.incrementCounter(
        "connected_device_rule_effect_outcomes_total",
        1,
        { outcome: "succeeded" },
      );
      return {
        execution: completed ?? effectExecution,
        targetConversationId,
      };
    } catch (error) {
      const failed = this.failedEffectExecution(
        effectExecution,
        effect,
        error,
      );
      const updated = await this.repository.updateEventWatcherEffectExecution(
        failed.id,
        failed,
      );
      this.metricsService?.incrementCounter(
        "connected_device_rule_effect_outcomes_total",
        1,
        {
          outcome: failed.status === "outcome_unknown"
            ? "unknown"
            : "failed",
        },
      );
      return { execution: updated ?? failed };
    }
  }

  private async resolveExistingEffectExecution(
    execution: ConnectedDeviceEventWatcherEffectExecution,
  ): Promise<EffectExecutionResult> {
    if (execution.status !== "pending") {
      this.metricsService?.incrementCounter(
        "connected_device_rule_effect_claims_total",
        1,
        { outcome: "deduplicated" },
      );
      return { execution };
    }

    this.metricsService?.incrementCounter(
      "connected_device_rule_effect_outcomes_total",
      1,
      { outcome: "unknown" },
    );
    const uncertain = await this.repository.updateEventWatcherEffectExecution(
      execution.id,
      {
        status: "outcome_unknown",
        error: "Prior effect outcome could not be confirmed",
        completedAt: new Date(),
      },
    );
    return { execution: uncertain ?? execution };
  }

  private async performEffect(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    effect: ConnectedDeviceEventRuleEffect,
    execution: ConnectedDeviceEventWatcherEffectExecution,
    abortSignal?: AbortSignal,
  ): Promise<string | undefined> {
    const device = await this.repository.findDeviceById(
      watcher.userId,
      event.deviceId,
    );
    abortSignal?.throwIfAborted();
    switch (effect.type) {
      case "notify":
        await this.executeNotifyEffect(
          watcher,
          event,
          effect,
          execution,
          device ?? undefined,
        );
        return undefined;
      case "post_message":
        return this.executePostMessageEffect(
          watcher,
          event,
          effect,
          execution,
          device ?? undefined,
        );
      case "run_ai":
        return this.executeRunAiEffect(
          watcher,
          event,
          effect,
          execution,
          device ?? undefined,
        );
      case "realtime_media":
        await this.executeRealtimeMediaEffect(watcher, event, effect);
        return undefined;
      default:
        await this.executeInvokeDeviceActionEffect(
          watcher,
          event,
          effect,
          execution,
        );
        return undefined;
    }
  }

  private async executePostMessageEffect(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    effect: Extract<ConnectedDeviceEventRuleEffect, { type: "post_message" }>,
    execution: ConnectedDeviceEventWatcherEffectExecution,
    device?: ConnectedDevice,
  ): Promise<string | undefined> {
    const conversationId = await this.resolveConversation(
      watcher,
      effect.delivery,
      device,
    );
    execution.conversationId = conversationId;
    const mediaContent = await this.eventMediaContent(
      effect.includeEventMedia,
      watcher.userId,
      event,
    );
    await this.postAssistantMessage(
      conversationId,
      effect.message || this.defaultMessage(event, device),
      mediaContent,
    );
    if (effect.notify !== false) {
      const notification = await this.createConversationNotification(
        watcher,
        event,
        effect.title || this.defaultTitle(effect, event, device),
        effect.message || this.defaultMessage(event, device),
        conversationId,
      );
      execution.notificationId = notification.id;
    }
    return effect.delivery === "dedicated_conversation"
      ? conversationId
      : undefined;
  }

  private async executeRunAiEffect(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    effect: ConnectedDeviceEventRuleRunAiEffect,
    execution: ConnectedDeviceEventWatcherEffectExecution,
    device?: ConnectedDevice,
  ): Promise<string | undefined> {
    const conversationId = await this.resolveConversation(
      watcher,
      effect.delivery,
      device,
    );
    execution.conversationId = conversationId;
    const content = [
      ...this.buildRunAiContent(watcher, event, effect, device),
      ...await this.eventMediaContent(
        effect.includeEventMedia,
        watcher.userId,
        event,
      ),
    ];
    const result = await this.ruleRunDispatcher.createRunFromDeviceRule({
      userId: watcher.userId,
      conversationId,
      content,
      instructions: effect.instructions,
      deviceEventWatcherId: watcher.id,
      deviceEventId: event.id,
    });
    execution.runId = result.runId;
    if (effect.notifyOnCompletion !== false) {
      const notification = await this.createConversationNotification(
        watcher,
        event,
        effect.title || this.defaultTitle(effect, event, device),
        "GAIA is responding to a device rule.",
        conversationId,
        result.runId,
      );
      execution.notificationId = notification.id;
    }
    return effect.delivery === "dedicated_conversation"
      ? conversationId
      : undefined;
  }

  private async executeNotifyEffect(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    effect: ConnectedDeviceEventRuleEffect,
    execution: ConnectedDeviceEventWatcherEffectExecution,
    device?: ConnectedDevice,
  ): Promise<void> {
    const notification = await this.notificationAppService.createNotification({
      userId: watcher.userId,
      type: "connected_device.event_rule.triggered",
      title: "title" in effect && effect.title ? effect.title : this.defaultTitle(effect, event, device),
      preview: "message" in effect && effect.message ? effect.message : this.defaultMessage(event, device),
      priority: event.severity === "error" ? "high" : "normal",
      sourceType: "connected_device_event_rule",
      sourceId: watcher.id,
      metadata: this.notificationMetadata(watcher, event, effect),
      action: {
        type: "open_settings",
        label: "Open Connected Devices",
        data: { tab: "connected-devices", deviceId: event.deviceId, eventId: event.id, ruleId: watcher.id },
      },
    });
    execution.notificationId = notification.id;
  }

  private async executeInvokeDeviceActionEffect(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    effect: ConnectedDeviceEventRuleInvokeDeviceActionEffect,
    execution: ConnectedDeviceEventWatcherEffectExecution,
  ): Promise<void> {
    const targetDeviceId = effect.target.kind === "event_device" ? event.deviceId : effect.target.deviceId;
    const targetDevice = await this.repository.findDeviceById(watcher.userId, targetDeviceId);
    if (!targetDevice || targetDevice.status === "revoked") {
      throw new Error("Target connected device is not available");
    }
    if (targetDevice.supportedActions?.length && !targetDevice.supportedActions.includes(effect.action)) {
      throw new Error(`Target connected device does not support action ${effect.action}`);
    }
    if (targetDevice.defaultPermissions[effect.requiredPermission] === false) {
      throw new Error(`Target connected device does not allow ${effect.requiredPermission} actions`);
    }

    await this.actionInvoker.invoke(watcher.userId, {
      deviceId: targetDevice.id,
      action: effect.action,
      payload: effect.payload,
      timeoutMs: effect.timeoutMs,
      requiredPermission: effect.requiredPermission,
      idempotencyKey: `${watcher.id}:${event.id}:${effect.id}`,
    });
    execution.deviceId = targetDevice.id;
  }

  private async executeRealtimeMediaEffect(
    watcher: ConnectedDeviceEventWatcher,
    event: ConnectedDeviceEvent,
    effect: ConnectedDeviceEventRuleRealtimeMediaEffect,
  ): Promise<void> {
    if (!this.realtimeMediaRuleEffects) throw new Error("Realtime media is unavailable");
    const deviceId = effect.target.kind === "event_device" ? event.deviceId : effect.target.deviceId;
    await this.realtimeMediaRuleEffects.execute({
      userId: watcher.userId,
      deviceId,
      sourceId: effect.sourceId,
      profileId: effect.profileId,
      operation: effect.operation,
      maximumSeconds: effect.maximumSeconds,
      idempotencyKey: `rule:${watcher.id}:${event.id}:${effect.id}`,
      prompt: effect.prompt,
      frameCount: effect.frameCount,
      retainEvidence: effect.retainEvidence,
    });
  }

  private failedEffectExecution(
    execution: ConnectedDeviceEventWatcherEffectExecution,
    effect: ConnectedDeviceEventRuleEffect,
    error: unknown,
  ): ConnectedDeviceEventWatcherEffectExecution {
    const message = this.sanitizeError(error instanceof Error ? error.message : String(error));
    return {
      ...execution,
      status: effect.type === "invoke_device_action"
        ? "outcome_unknown"
        : "error",
      error: message,
      completedAt: new Date(),
    };
  }

  private async resolveConversation(watcher: ConnectedDeviceEventWatcher, delivery: ConnectedDeviceEventRuleDelivery, device?: ConnectedDevice): Promise<string> {
    if (delivery === "origin_conversation") {
      if (!watcher.rule.originConversationId) {
        throw new Error("Origin conversation is required for this rule");
      }
      const conversation = await this.conversationAppService.getConversationById(watcher.rule.originConversationId, watcher.userId);
      if (!conversation || conversation.userId !== watcher.userId) {
        throw new Error("Origin conversation was not found");
      }
      return conversation.id!;
    }

    if (watcher.targetConversationId) {
      const conversation = await this.conversationAppService.getConversationById(watcher.targetConversationId, watcher.userId).catch(() => null);
      if (conversation?.userId === watcher.userId) {
        return conversation.id!;
      }
    }

    const conversation = await this.conversationAppService.createConversation({
      userId: watcher.userId,
      model: this.ruleModelProvider.getDefaultConversationModel(),
      title: `${device?.label ?? "Device"} Alerts`,
      source: "connected_device_rule",
      sourceConversationId: watcher.id,
    });
    return conversation.id;
  }

  private async postAssistantMessage(conversationId: string, text: string, mediaContent: ContentItem[] = []): Promise<void> {
    const message: Message = {
      id: uuidv4(),
      role: "assistant",
      content: [{ type: "text", text }, ...mediaContent],
      timestamp: new Date(),
      conversationId,
    };
    const saved = await this.messageRepository.save(message);
    await this.conversationActivityService.recordMessageActivity(saved, "assistant_message");
  }

  private createConversationNotification(watcher: ConnectedDeviceEventWatcher, event: ConnectedDeviceEvent, title: string, preview: string, conversationId: string, runId?: string) {
    return this.notificationAppService.createNotification({
      userId: watcher.userId,
      type: "connected_device.event_rule.triggered",
      title,
      preview,
      priority: event.severity === "error" ? "high" : "normal",
      sourceType: "connected_device_event_rule",
      sourceId: watcher.id,
      metadata: this.notificationMetadata(watcher, event),
      action: {
        type: "open_conversation",
        targetId: conversationId,
        label: "Open conversation",
        data: runId ? { runId, eventId: event.id, deviceId: event.deviceId } : { eventId: event.id, deviceId: event.deviceId },
      },
    });
  }

  private buildRunAiContent(watcher: ConnectedDeviceEventWatcher, event: ConnectedDeviceEvent, effect: ConnectedDeviceEventRuleRunAiEffect, device?: ConnectedDevice): ContentItem[] {
    return [{
      type: "text",
      text: [
        `Device rule triggered: ${watcher.name}`,
        `Device: ${device?.label ?? event.deviceId}`,
        `Event: ${event.eventType}`,
        `Occurred at: ${event.occurredAt.toISOString()}`,
        `Payload: ${this.safePayloadSummary(event.payload)}`,
        "",
        effect.message || "Respond to this device event according to the rule instructions.",
      ].join("\n"),
    }];
  }

  private async eventMediaContent(includeEventMedia: boolean | undefined, userId: string, event: ConnectedDeviceEvent): Promise<ContentItem[]> {
    if (!includeEventMedia) return [];
    const mediaId = this.firstEventMediaId(event.payload);
    if (!mediaId) {
      throw new Error("Triggering device event did not include media");
    }
    return [await this.mediaAppService.getMediaContent(mediaId, userId)];
  }

  private firstEventMediaId(payload: unknown): string | undefined {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
    const record = payload as Record<string, unknown>;
    if (typeof record.mediaId === "string" && record.mediaId.trim()) {
      return record.mediaId.trim();
    }
    if (Array.isArray(record.mediaIds)) {
      const first = record.mediaIds.find(value => typeof value === "string" && value.trim());
      return typeof first === "string" ? first.trim() : undefined;
    }
    return undefined;
  }

  private matchesCondition(condition: ConnectedDeviceEventRuleCondition | null | undefined, event: ConnectedDeviceEvent): boolean {
    if (!condition) return true;
    if (condition.operator === "time_window") {
      return this.isWithinTimeWindow(condition, event.occurredAt);
    }
    const value = this.readPayloadPath(event.payload, condition.path);
    if (condition.operator === "payload_equals") {
      return JSON.stringify(value) === JSON.stringify(condition.value);
    }
    const numberValue = Number(value);
    if (!Number.isFinite(numberValue)) return false;
    return condition.operator === "number_greater_than"
      ? numberValue > condition.value
      : numberValue < condition.value;
  }

  private readPayloadPath(payload: unknown, path: string): unknown {
    const segments = path.split(".").filter(Boolean);
    const normalizedSegments = segments[0] === "payload" ? segments.slice(1) : segments;
    return normalizedSegments.reduce<unknown>((current, segment) => {
      if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
      return (current as Record<string, unknown>)[segment];
    }, payload);
  }

  private isWithinTimeWindow(condition: Extract<ConnectedDeviceEventRuleCondition, { operator: "time_window" }>, date: Date): boolean {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: condition.timezone || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
    const current = `${parts.hour}:${parts.minute}`;
    return condition.start <= condition.end
      ? current >= condition.start && current <= condition.end
      : current >= condition.start || current <= condition.end;
  }

  private isInCooldown(watcher: ConnectedDeviceEventWatcher, now: Date): boolean {
    if (!watcher.lastTriggeredAt) return false;
    return now.getTime() - watcher.lastTriggeredAt.getTime() < watcher.rule.cooldownSeconds * 1000;
  }

  private isInFailureBackoff(watcher: ConnectedDeviceEventWatcher, now: Date): boolean {
    if (!watcher.lastErrorAt) return false;
    return now.getTime() - watcher.lastErrorAt.getTime() < watcher.rule.failureBackoffSeconds * 1000;
  }

  private async normalizeRule(
    userId: string,
    input: UpsertConnectedDeviceEventRuleInput,
    existing?: ConnectedDeviceEventRule,
  ): Promise<ConnectedDeviceEventRule> {
    const effects = input.effects !== undefined
      ? await this.normalizeEffects(userId, input.effects, false)
      : existing?.effects ?? await this.normalizeEffects(userId, [], true);

    return {
      deviceId: input.deviceId !== undefined
        ? await this.normalizeDeviceId(userId, input.deviceId)
        : existing?.deviceId ?? null,
      eventType: input.eventType !== undefined || !existing
        ? this.normalizeEventType(input.eventType ?? existing?.eventType)
        : existing.eventType,
      condition: input.condition !== undefined
        ? this.normalizeCondition(input.condition)
        : existing?.condition ?? null,
      cooldownSeconds: input.cooldownSeconds !== undefined || input.effects || !existing
        ? this.normalizeCooldown(input.cooldownSeconds ?? existing?.cooldownSeconds, effects)
        : existing.cooldownSeconds,
      failureBackoffSeconds: input.failureBackoffSeconds !== undefined || input.effects || !existing
        ? this.normalizeFailureBackoff(input.failureBackoffSeconds ?? existing?.failureBackoffSeconds, effects)
        : existing.failureBackoffSeconds,
      hourlyAttemptLimit: input.hourlyAttemptLimit !== undefined || !existing
        ? this.normalizeHourlyAttemptLimit(input.hourlyAttemptLimit ?? existing?.hourlyAttemptLimit)
        : existing.hourlyAttemptLimit,
      effects,
      originConversationId: input.originConversationId !== undefined || input.effects || !existing
        ? await this.normalizeOriginConversationId(userId, input.originConversationId ?? existing?.originConversationId, effects)
        : existing.originConversationId ?? null,
    };
  }

  private async normalizeEffects(userId: string, effects: ConnectedDeviceEventRuleEffect[], useDefault: boolean): Promise<ConnectedDeviceEventRuleEffect[]> {
    if (!useDefault && effects.length === 0) {
      throw new AppError(400, "Device rules require at least one effect", { code: "connected_device_rule_effects_required" });
    }
    const sourceEffects = effects.length > 0 ? effects : [this.defaultNotifyEffect()];
    const normalized = await Promise.all(sourceEffects.map(effect => this.normalizeEffect(userId, effect)));
    if (!normalized.some(effect => effect.enabled)) {
      throw new AppError(400, "Device rules require at least one enabled effect", { code: "connected_device_rule_effects_required" });
    }
    return normalized;
  }

  private async normalizeEffect(userId: string, effect: ConnectedDeviceEventRuleEffect): Promise<ConnectedDeviceEventRuleEffect> {
    const base = {
      id: this.normalizeEffectId(effect.id),
      enabled: effect.enabled !== false,
      required: effect.required !== false,
      delaySeconds: this.normalizeEffectDelay(effect.delaySeconds),
      label: effect.label?.trim().slice(0, 120) || undefined,
    };

    if (effect.type === "notify") {
      return {
        ...base,
        type: "notify",
        delivery: "notification_only",
        title: effect.title?.trim().slice(0, 160) || undefined,
        message: effect.message?.trim().slice(0, 4000) || undefined,
      };
    }
    if (effect.type === "post_message") {
      return {
        ...base,
        type: "post_message",
        delivery: this.normalizeConversationDelivery(effect.delivery),
        title: effect.title?.trim().slice(0, 160) || undefined,
        message: effect.message?.trim().slice(0, 4000) || undefined,
        notify: effect.notify,
        includeEventMedia: effect.includeEventMedia === true,
      };
    }
    if (effect.type === "run_ai") {
      if (!effect.instructions?.trim()) {
        throw new AppError(400, "AI device rule effects require instructions", { code: "connected_device_rule_instructions_required" });
      }
      return {
        ...base,
        type: "run_ai",
        delivery: this.normalizeConversationDelivery(effect.delivery),
        title: effect.title?.trim().slice(0, 160) || undefined,
        message: effect.message?.trim().slice(0, 4000) || undefined,
        instructions: effect.instructions.trim().slice(0, 8000),
        notifyOnCompletion: effect.notifyOnCompletion,
        includeEventMedia: effect.includeEventMedia === true,
      };
    }
    if (effect.type === "invoke_device_action") {
      return this.normalizeInvokeEffect(userId, effect, base);
    }
    if (effect.type === "realtime_media") {
      return this.normalizeRealtimeMediaEffect(userId, effect, base);
    }
    throw new AppError(400, "Unsupported device rule effect", { code: "connected_device_rule_effect_invalid" });
  }

  private async normalizeInvokeEffect(
    userId: string,
    effect: ConnectedDeviceEventRuleInvokeDeviceActionEffect,
    base: Pick<ConnectedDeviceEventRuleInvokeDeviceActionEffect, "id" | "enabled" | "required" | "label">,
  ): Promise<ConnectedDeviceEventRuleInvokeDeviceActionEffect> {
    const action = effect.action?.trim();
    if (!action || action.length > 160) {
      throw new AppError(400, "Device rule action is required", { code: "connected_device_rule_effect_invalid" });
    }

    const target = await this.normalizeEffectTarget(userId, effect.target);
    const permission = this.normalizePermission(effect.requiredPermission);
    const timeoutMs = effect.timeoutMs === undefined
      ? undefined
      : Math.max(500, Math.min(Math.floor(effect.timeoutMs), 120_000));
    const payload = this.normalizeEffectPayload(effect.payload);

    if (target.kind === "device") {
      const device = await this.repository.findDeviceById(userId, target.deviceId);
      if (!device || device.status === "revoked") {
        throw new AppError(404, "Target connected device not found", { code: "connected_device_not_found" });
      }
      if (device.supportedActions?.length && !device.supportedActions.includes(action)) {
        throw new AppError(400, "Target device does not support this action", { code: "connected_device_action_unsupported" });
      }
      if (device.defaultPermissions[permission] === false) {
        throw new AppError(400, "Target device does not allow this permission", { code: "connected_device_action_permission_denied" });
      }
    }

    return {
      ...base,
      type: "invoke_device_action",
      target,
      action,
      payload,
      requiredPermission: permission,
      timeoutMs,
    };
  }

  private async normalizeRealtimeMediaEffect(
    userId: string,
    effect: ConnectedDeviceEventRuleRealtimeMediaEffect,
    base: Pick<ConnectedDeviceEventRuleRealtimeMediaEffect, "id" | "enabled" | "required" | "label">,
  ): Promise<ConnectedDeviceEventRuleRealtimeMediaEffect> {
    if (!["start_stream", "start_recording", "analyze_stream"].includes(effect.operation)) {
      throw new AppError(400, "Realtime media rule operation is invalid", { code: "connected_device_rule_effect_invalid" });
    }
    const sourceId = effect.sourceId?.trim();
    const profileId = effect.profileId?.trim();
    if (!sourceId || sourceId.length > 80 || !profileId || profileId.length > 80) {
      throw new AppError(400, "Realtime media source and profile are required", { code: "connected_device_rule_effect_invalid" });
    }
    const target = await this.normalizeEffectTarget(userId, effect.target);
    if (target.kind === "device") {
      const device = await this.repository.findDeviceById(userId, target.deviceId);
      const source = device?.realtimeMediaSources?.find(candidate => candidate.sourceId === sourceId);
      if (!device || device.status === "revoked" || !source?.profiles.some(profile => profile.id === profileId)) {
        throw new AppError(400, "Target device does not advertise this realtime media profile", { code: "realtime_media_source_unavailable" });
      }
    }
    const maximumSeconds = Math.max(30, Math.min(Math.floor(effect.maximumSeconds || 300), 1_800));
    if (effect.operation === "analyze_stream" && !effect.prompt?.trim()) {
      throw new AppError(400, "Realtime media analysis rules require a prompt", { code: "connected_device_rule_instructions_required" });
    }
    return {
      ...base,
      type: "realtime_media",
      operation: effect.operation,
      target,
      sourceId,
      profileId,
      maximumSeconds,
      prompt: effect.prompt?.trim().slice(0, 8_000) || undefined,
      frameCount: effect.operation === "analyze_stream" ? Math.max(1, Math.min(Math.floor(effect.frameCount ?? 1), 5)) : undefined,
      retainEvidence: effect.operation === "analyze_stream" ? effect.retainEvidence === true : undefined,
    };
  }

  private normalizeEffectTarget(userId: string, target?: ConnectedDeviceEventRuleInvokeDeviceActionEffect["target"]): Promise<ConnectedDeviceEventRuleInvokeDeviceActionEffect["target"]> {
    if (!target || target.kind === "event_device") {
      return Promise.resolve({ kind: "event_device" });
    }
    if (target.kind === "device" && target.deviceId) {
      return Promise.resolve({ kind: "device", deviceId: target.deviceId });
    }
    throw new AppError(400, "Device rule action target is invalid", { code: "connected_device_rule_effect_invalid" });
  }

  private normalizePermission(permission?: ConnectedDevicePermissionCategory): ConnectedDevicePermissionCategory {
    return ["read", "write", "shell", "gui"].includes(permission ?? "")
      ? permission!
      : "write";
  }

  private normalizeEffectPayload(payload: unknown): unknown {
    if (payload === undefined) return undefined;
    let serialized: string;
    try {
      serialized = JSON.stringify(payload);
    } catch {
      throw new AppError(400, "Device rule action payload must be JSON serializable", { code: "connected_device_rule_effect_payload_invalid" });
    }
    if (serialized === undefined || serialized.length > ConnectedDeviceEventWatcherService.MAX_EFFECT_PAYLOAD_BYTES) {
      throw new AppError(400, "Device rule action payload is too large or invalid", { code: "connected_device_rule_effect_payload_invalid" });
    }
    return JSON.parse(serialized);
  }

  private normalizeConversationDelivery(delivery: ConnectedDeviceEventRuleDelivery): "origin_conversation" | "dedicated_conversation" {
    if (delivery === "origin_conversation" || delivery === "dedicated_conversation") {
      return delivery;
    }
    return "dedicated_conversation";
  }

  private normalizeEffectId(id?: string): string {
    const normalized = id?.trim();
    return normalized && normalized.length <= 80 ? normalized : uuidv4();
  }

  private normalizeEffectDelay(value?: number | null): number | undefined {
    if (value === undefined || value === null || value === 0) {
      return undefined;
    }
    if (!Number.isFinite(value) || value < 1 || value > ConnectedDeviceEventWatcherService.MAX_EFFECT_DELAY_SECONDS) {
      throw new AppError(400, `Device rule effect delay must be between 1 and ${ConnectedDeviceEventWatcherService.MAX_EFFECT_DELAY_SECONDS} seconds`, { code: "connected_device_rule_effect_delay_invalid" });
    }
    return Math.floor(value);
  }

  private delayEffect(
    delaySeconds?: number,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    if (!delaySeconds || delaySeconds <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        abortSignal?.removeEventListener("abort", abort);
        reject(abortSignal?.reason ?? new Error("Device rule evaluation aborted"));
      };
      const timer = setTimeout(() => {
        abortSignal?.removeEventListener("abort", abort);
        resolve();
      }, delaySeconds * 1000);
      timer.unref?.();
      abortSignal?.addEventListener("abort", abort, { once: true });
      if (abortSignal?.aborted) abort();
    });
  }

  private defaultNotifyEffect(): ConnectedDeviceEventRuleEffect {
    return {
      id: uuidv4(),
      type: "notify",
      enabled: true,
      required: true,
      delivery: "notification_only",
    };
  }

  private normalizeCooldown(value: number | undefined, effects: ConnectedDeviceEventRuleEffect[]): number {
    const minimum = effects.some(effect => effect.type === "run_ai" || effect.type === "realtime_media")
      ? ConnectedDeviceEventWatcherService.MIN_RUN_AI_COOLDOWN_SECONDS
      : effects.some(effect => effect.type === "invoke_device_action")
        ? ConnectedDeviceEventWatcherService.MIN_INVOKE_ACTION_COOLDOWN_SECONDS
        : 0;
    const defaultValue = effects.some(effect => effect.type === "run_ai" || effect.type === "realtime_media")
      ? ConnectedDeviceEventWatcherService.DEFAULT_COOLDOWN_SECONDS
      : effects.some(effect => effect.type === "invoke_device_action")
        ? ConnectedDeviceEventWatcherService.DEFAULT_INVOKE_ACTION_COOLDOWN_SECONDS
        : ConnectedDeviceEventWatcherService.DEFAULT_COOLDOWN_SECONDS;
    return Math.max(minimum, Math.min(Number.isFinite(value) ? Math.floor(value!) : defaultValue, 86_400));
  }

  private normalizeFailureBackoff(value: number | undefined, effects: ConnectedDeviceEventRuleEffect[]): number {
    const minimum = effects.some(effect => effect.type === "run_ai" || effect.type === "realtime_media")
      ? ConnectedDeviceEventWatcherService.MIN_RUN_AI_FAILURE_BACKOFF_SECONDS
      : 0;
    return Math.max(minimum, Math.min(Number.isFinite(value) ? Math.floor(value!) : ConnectedDeviceEventWatcherService.DEFAULT_FAILURE_BACKOFF_SECONDS, 86_400));
  }

  private normalizeHourlyAttemptLimit(value: number | undefined): number {
    return Math.max(1, Math.min(
      Number.isFinite(value) ? Math.floor(value!) : ConnectedDeviceEventWatcherService.DEFAULT_HOURLY_ATTEMPT_LIMIT,
      CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT,
    ));
  }

  private normalizeName(name?: string): string {
    const normalized = name?.trim();
    if (!normalized) {
      return "Device rule";
    }
    return normalized.slice(0, 160);
  }

  private normalizeEventType(eventType?: string): string {
    const normalized = eventType?.trim();
    if (!normalized || normalized.length > 160) {
      throw new AppError(400, "Device rule event type is required", { code: "connected_device_rule_event_type_invalid" });
    }
    return normalized;
  }

  private normalizeCondition(condition?: ConnectedDeviceEventRuleCondition | null): ConnectedDeviceEventRuleCondition | null {
    if (!condition) return null;
    if (condition.operator === "time_window") {
      if (!/^\d{2}:\d{2}$/.test(condition.start) || !/^\d{2}:\d{2}$/.test(condition.end)) {
        throw new AppError(400, "Time window must use HH:mm values", { code: "connected_device_rule_condition_invalid" });
      }
      return { operator: "time_window", start: condition.start, end: condition.end, timezone: condition.timezone?.slice(0, 80) };
    }
    if (!condition.path || condition.path.length > 200 || !/^[A-Za-z0-9_.-]+$/.test(condition.path)) {
      throw new AppError(400, "Device rule condition path is invalid", { code: "connected_device_rule_condition_invalid" });
    }
    if (condition.operator === "number_greater_than" || condition.operator === "number_less_than") {
      if (!Number.isFinite(condition.value)) {
        throw new AppError(400, "Device rule numeric condition requires a number", { code: "connected_device_rule_condition_invalid" });
      }
      return condition;
    }
    if (condition.operator === "payload_equals") return condition;
    throw new AppError(400, "Device rule condition is unsupported", { code: "connected_device_rule_condition_invalid" });
  }

  private async normalizeDeviceId(userId: string, deviceId?: string | null): Promise<string | null> {
    if (!deviceId) return null;
    const device = await this.repository.findDeviceById(userId, deviceId);
    if (!device || device.status === "revoked") {
      throw new AppError(404, "Connected device not found", { code: "connected_device_not_found" });
    }
    return device.id;
  }

  private async normalizeOriginConversationId(userId: string, conversationId: string | null | undefined, effects: ConnectedDeviceEventRuleEffect[]): Promise<string | null> {
    if (!effects.some(effect => "delivery" in effect && effect.delivery === "origin_conversation")) return null;
    if (!conversationId) {
      throw new AppError(400, "Origin conversation is required", { code: "connected_device_rule_origin_conversation_required" });
    }
    const conversation = await this.conversationAppService.getConversationById(conversationId, userId);
    if (!conversation || conversation.userId !== userId) {
      throw new AppError(404, "Origin conversation not found", { code: "conversation_not_found" });
    }
    return conversation.id!;
  }

  private async requireRule(userId: string, ruleId: string): Promise<ConnectedDeviceEventWatcher> {
    const watcher = await this.repository.findEventWatcherById(userId, ruleId);
    if (!watcher) {
      throw new AppError(404, "Connected device rule not found", { code: "connected_device_rule_not_found" });
    }
    return watcher;
  }

  private defaultTitle(effect: ConnectedDeviceEventRuleEffect, event: ConnectedDeviceEvent, device?: ConnectedDevice): string {
    return effect.type === "run_ai"
      ? `GAIA is responding to ${device?.label ?? "a device"}`
      : `${device?.label ?? "Device"}: ${event.eventType}`;
  }

  private defaultMessage(event: ConnectedDeviceEvent, device?: ConnectedDevice): string {
    return `${device?.label ?? "Device"} reported ${event.eventType}.`;
  }

  private notificationMetadata(watcher: ConnectedDeviceEventWatcher, event: ConnectedDeviceEvent, effect?: ConnectedDeviceEventRuleEffect): Record<string, unknown> {
    return {
      ruleId: watcher.id,
      effectId: effect?.id,
      effectType: effect?.type,
      deviceId: event.deviceId,
      eventId: event.id,
      eventType: event.eventType,
    };
  }

  private safePayloadSummary(payload: unknown): string {
    if (payload === undefined) return "not reported";
    const serialized = JSON.stringify(payload);
    return serialized.length > 1200 ? `${serialized.slice(0, 1200)}...` : serialized;
  }

  private sanitizeError(error: string): string {
    return error.replace(/gdk_[A-Za-z0-9_-]+_[A-Za-z0-9_-]+/g, "gdk_[redacted]").slice(0, 1000);
  }
}
