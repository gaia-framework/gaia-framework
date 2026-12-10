import type { ConfigService } from "@gaia-framework/config";
import { PERSONAL_CONTEXT_SCOPE, sameContextScope, type ContextScope } from "../../../../core/domain/models/projects/ContextScope.js";
import type { ContextScopeResolver } from "../../../../core/domain/ports/services/ContextScopeResolver.js";
import type { ConnectedDeviceAppService } from "../../../devices/application/services/ConnectedDeviceAppService.js";
import type { ConnectedDeviceEventWatcher, ConnectedDeviceEventRuleEffect } from "../../../devices/domain/entities/ConnectedDevice.js";
import type { ConnectedDeviceRepository } from "../../../devices/domain/ports/repositories/ConnectedDeviceRepository.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { WatcherDefinitionError } from "../../domain/WatcherDefinitionError.js";
import type { ManagedWatcher, WatcherCaller, WatcherManagement, WatcherRequest, WatcherUpdate } from "../../application/WatcherManagement.js";
import type { WatcherService } from "../../application/WatcherService.js";
import type { WatcherCheck, WatcherPatch } from "../../domain/Watcher.js";
import type { WatcherWakeups } from "../workers/WatcherWakeups.js";

type NativeSource = Extract<WatcherRequest["observe"], { kind: "device_rule" }>;

function projectRule(record: ConnectedDeviceEventWatcher): ManagedWatcher {
  const { originConversationId, ...rule } = record.rule;
  return {
    contextScope: record.managementScope, engine: "device_rule", id: record.id, userId: record.userId, name: record.name,
    observe: { kind: "device_rule", ...rule }, instruction: record.name,
    conversationId: originConversationId ?? null, repeat: "ongoing", matchBehavior: "condition",
    firstCheck: "evaluate", onMatch: rule.effects.some(effect => effect.type === "run_ai") ? "run" : "notify",
    status: record.enabled ? "active" : "paused", revision: record.admissionVersion ?? 0, nextCheckAt: null,
    lastGoodCheckId: null, lastError: record.lastError ?? null,
    createdAt: record.createdAt.toISOString(), updatedAt: record.updatedAt.toISOString(),
  };
}

export class WatcherManagementService implements WatcherManagement {
  constructor(
    private readonly watchers: WatcherService,
    private readonly getDevices: () => ConnectedDeviceAppService,
    private readonly rules: ConnectedDeviceRepository,
    private readonly config: ConfigService,
    private readonly scopes: ContextScopeResolver,
    private readonly wakeups: WatcherWakeups,
  ) {}

  private get devices(): ConnectedDeviceAppService {
    return this.getDevices();
  }

  private enabled() {
    if (this.config.getOptionalBoolean("watchers.enabled") === false) throw new AppError(404, "Watchers are disabled.");
  }

  async create(userId: string, input: WatcherRequest, conversationId?: string, caller?: WatcherCaller): Promise<ManagedWatcher> {
    this.enabled();
    if (caller && conversationId !== caller.conversationId) throw new AppError(403, "Watcher origin is inconsistent.");
    const scope = await this.scopes.resolve(userId, conversationId, caller?.contextScope);
    if (input.observe.kind === "device_rule") {
      this.assertNativeOptions(input);
      const source = await this.nativeSource(userId, input.observe);
      const record = await this.devices.createEventRule(userId, {
        ...source, name: input.name ?? input.instruction.slice(0, 160), originConversationId: conversationId,
      }, scope, ...(caller?.reservedId ? [caller.reservedId] : []));

      return projectRule(record);
    }

    const watcher = await this.watchers.create(userId, { ...input, observe: input.observe, contextScope: scope }, conversationId, caller && (caller.selectedFunctions ?? []), ...(caller?.reservedId ? [caller.reservedId] : []));
    if (watcher.nextCheckAt) this.wakeups.request(watcher.id, new Date(watcher.nextCheckAt));
    return watcher;
  }

  async get(userId: string, id: string, caller?: WatcherCaller): Promise<ManagedWatcher> {
    this.enabled();
    const native = await this.rules.findEventWatcherById(userId, id);
    const watcher = native ? projectRule(native) : await this.watchers.get(userId, id);
    if (watcher.userId !== userId) throw new AppError(404, "Watcher not found");
    if (caller) {
      const scope = await this.scopes.resolve(userId, caller.conversationId, caller.contextScope);
      if (!await this.inScope(userId, watcher, scope)) throw new AppError(404, "Watcher not found");
    }
    return watcher;
  }

  async list(userId: string, caller?: WatcherCaller): Promise<ManagedWatcher[]> {
    this.enabled();
    const result: ManagedWatcher[] = [...await this.watchers.list(userId)];
    let offset = 0;

    while (true) {
      const page = await this.devices.listEventRules(userId, { offset, limit: 100 });
      result.push(...page.map(projectRule));
      if (page.length < 100) break;
      offset += page.length;
    }

    const visible: ManagedWatcher[] = [];
    if (caller) {
      const scope = await this.scopes.resolve(userId, caller.conversationId, caller.contextScope);
      for (const watcher of result) {
        if (await this.inScope(userId, watcher, scope)) visible.push(watcher);
      }
    }

    return (caller ? visible : result).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }

  async update(userId: string, id: string, changes: WatcherUpdate, caller?: WatcherCaller): Promise<ManagedWatcher> {
    const current = await this.get(userId, id, caller);
    if (current.observe.kind === "device_rule") {
      this.assertNativeOptions(changes);
      if (changes.observe && changes.observe.kind !== "device_rule") throw new WatcherDefinitionError(400, "Create a new watcher to change its engine.");
      const source = changes.observe && await this.nativeSource(userId, changes.observe);
      return projectRule(await this.devices.updateEventRule(userId, id, {
        ...source, name: changes.name ?? changes.instruction?.slice(0, 160),
      }));
    }

    if (changes.observe?.kind === "device_rule") throw new WatcherDefinitionError(400, "Create a new rule to switch engines.");
    const patch: WatcherPatch = { ...changes, observe: changes.observe };
    if (!changes.observe) delete patch.observe;

    const watcher = await this.watchers.update(userId, id, patch, caller && (caller.selectedFunctions ?? []));
    if (watcher.nextCheckAt) this.wakeups.request(id, new Date(watcher.nextCheckAt));
    return watcher;
  }

  async pause(userId: string, id: string, caller?: WatcherCaller): Promise<ManagedWatcher> {
    const current = await this.get(userId, id, caller);
    return current.observe.kind === "device_rule"
      ? projectRule(await this.devices.updateEventRule(userId, id, { enabled: false }))
      : this.watchers.pause(userId, id);
  }

  async resume(userId: string, id: string, caller?: WatcherCaller): Promise<ManagedWatcher> {
    const current = await this.get(userId, id, caller);
    if (current.observe.kind === "device_rule") return projectRule(await this.devices.updateEventRule(userId, id, { enabled: true }));
    const watcher = await this.watchers.resume(userId, id, caller && (caller.selectedFunctions ?? []));
    if (watcher.nextCheckAt) this.wakeups.request(id, new Date(watcher.nextCheckAt));
    return watcher;
  }

  async remove(userId: string, id: string, caller?: WatcherCaller): Promise<void> {
    const current = await this.get(userId, id, caller);
    if (current.observe.kind === "device_rule") await this.devices.deleteEventRule(userId, id);
    else await this.watchers.remove(userId, id);
  }

  async getCheck(userId: string, id: string, checkId: string, caller?: WatcherCaller): Promise<WatcherCheck> {
    const checks = await this.readHistory(userId, id, caller, checkId);
    const check = checks.find(item => item.id === checkId);
    if (!check) throw new AppError(404, "Watcher check not found");
    return check;
  }

  history(userId: string, id: string, caller?: WatcherCaller): Promise<WatcherCheck[]> {
    return this.readHistory(userId, id, caller);
  }

  private async readHistory(userId: string, id: string, caller?: WatcherCaller, checkId?: string): Promise<WatcherCheck[]> {
    const current = await this.get(userId, id, caller);
    if (current.observe.kind !== "device_rule") return this.watchers.history(userId, id, checkId);

    const executions = await this.rules.listEventWatcherExecutions(userId, id, checkId);
    return executions.map(item => ({
      id: item.id, watcherId: id, revision: current.revision, scheduledAt: item.createdAt.toISOString(),
      observedAt: item.createdAt.toISOString(), gapStartedAt: null, gapEndedAt: null, priorCheckId: null,
      status: item.status === "pending" ? "processing" : item.status === "success" ? "completed" : "failed",
      decision: item.status === "success" ? "notify" : null, summary: item.error ?? `Device rule execution: ${item.status}.`,
      deliveryStatus: item.status === "pending" ? "dispatching" : item.status === "success" ? "delivered" : "failed",
      deliveryId: item.id, completedAt: null,
    }));
  }

  private async inScope(userId: string, watcher: ManagedWatcher, callerScope: ContextScope): Promise<boolean> {
    const captured = watcher.contextScope;
    if (captured && !sameContextScope(captured, callerScope)) return false;

    // Legacy rules carry an optional delivery conversation and no management scope.
    // Restrict them to personal context and hide items whose origin cannot be verified.
    if (!captured && !sameContextScope(callerScope, PERSONAL_CONTEXT_SCOPE)) return false;
    if (!watcher.conversationId) return true;

    try {
      const actual = await this.scopes.resolve(userId, watcher.conversationId, captured);
      return sameContextScope(actual, callerScope);
    } catch (error) {
      if (error instanceof AppError && [403, 404, 409].includes(error.statusCode)) return false;
      throw error;
    }
  }

  private assertNativeOptions(input: WatcherUpdate) {
    if (input.schedule || input.comparison || input.cooldownSeconds !== undefined || input.lookupTools?.length || input.actionTools?.length || input.model ||
        input.firstCheck === "baseline" || input.repeat === "once" || input.matchBehavior && input.matchBehavior !== "condition" || input.onMatch) {
      throw new WatcherDefinitionError(400, "Device rules use the advertised event, condition, and effects. Use a device event watcher for AI decisions or schedules.");
    }
  }

  private async nativeSource(userId: string, source: NativeSource) {
    const device = await this.devices.getDevice(userId, source.deviceId);
    const advertised = device.supportedEvents?.includes(source.eventType) || device.eventDescriptors?.some(event => event.event === source.eventType);
    if (device.status === "revoked" || !advertised) throw new WatcherDefinitionError(400, "The selected device does not advertise this event.");

    // The Devices application service supplies the optional effect defaults and validates targets.
    return { ...source, effects: source.effects as ConnectedDeviceEventRuleEffect[] };
  }
}
