import type { Container } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { AgentInvocationService } from "../../../../core/application/services/agents/AgentInvocationService.js";
import type { MemoryContextAppService } from "../../../../core/application/services/memory/MemoryContextAppService.js";
import type { ModelService } from "../../../../core/domain/services/models/ModelService.js";
import type { AssistantService } from "../../../../core/domain/services/assistants/AssistantService.js";
import type { NotificationAppService } from "../../../notifications/application/services/notifications/NotificationAppService.js";
import type { ToolRegistry } from "../../../../core/infrastructure/ai/tools/registry/ToolRegistry.js";
import type { ToolExecutor } from "../../../../core/infrastructure/ai/tools/base/ToolExecutor.js";
import type { RunAppService } from "../../../../core/application/services/runs/RunAppService.js";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { ConnectedDeviceAppService } from "../../../devices/application/services/ConnectedDeviceAppService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { BullMQScheduledTaskWakeupScheduler } from "../../../../core/infrastructure/services/tasks/BullMQScheduledTaskWakeupScheduler.js";
import { InMemoryScheduledTaskWakeupScheduler } from "../../../../core/infrastructure/services/tasks/InMemoryScheduledTaskWakeupScheduler.js";
import { resolveHostModeFromBullmqDurability } from "../../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js";
import { watcherEventIntakeType } from "../../../devices/application/services/WatcherEventIntake.js";
import { DeviceTypes } from "../../../devices/infrastructure/di/types.js";
import NotificationTypes from "../../../notifications/infrastructure/di/types.js";
import { WatcherService } from "../../application/WatcherService.js";
import type { WatcherEventInput } from "../../domain/Watcher.js";
import { WatcherTool } from "../ai/WatcherTool.js";
import { WatchersRouter } from "../api/WatchersRouter.js";
import { GaiaWatcherRuntime } from "../execution/GaiaWatcherRuntime.js";
import { WatcherManagementService } from "../execution/WatcherManagementService.js";
import { KnexWatcherRepository } from "../persistence/KnexWatcherRepository.js";
import { WatcherWakeups } from "../workers/WatcherWakeups.js";

export function registerWatchersModule(container: Container): void {
  container.bind(KnexWatcherRepository).toDynamicValue(ctx =>
    new KnexWatcherRepository(ctx.get(CoreTypes.KnexClient))).inSingletonScope();

  container.bind(WatcherWakeups).toDynamicValue(ctx => {
    const config = ctx.get<ConfigService>(CoreTypes.ConfigService);
    const logger = ctx.get<LoggerService>(CoreTypes.LoggerService);
    const scheduler = resolveHostModeFromBullmqDurability(config) === "dedicated-worker"
      ? new BullMQScheduledTaskWakeupScheduler(config, logger, undefined, undefined, "-watchers")
      : new InMemoryScheduledTaskWakeupScheduler(logger);
    return new WatcherWakeups(scheduler, logger);
  }).inSingletonScope();

  container.bind(WatcherService).toDynamicValue(ctx => new WatcherService(ctx.get(KnexWatcherRepository), new GaiaWatcherRuntime({
    config: ctx.get(CoreTypes.ConfigService),
    get registry() { return container.get<ToolRegistry>(CoreTypes.ToolRegistry); },
    get executor() { return container.get<ToolExecutor>(CoreTypes.ToolExecutor); },
    get runs() { return container.get<RunAppService>(CoreTypes.RunAppService); },
    get devices() { return container.get<ConnectedDeviceAppService>(DeviceTypes.ConnectedDeviceAppService); },
    scopes: ctx.get(CoreTypes.ContextScopeResolver), conversations: ctx.get(CoreTypes.ConversationRepository),
    get assistants() { return container.get<AssistantService>(CoreTypes.AssistantService); },
    get agents() { return container.get<AgentInvocationService>(CoreTypes.AgentInvocationService); },
    get memory() { return container.get<MemoryContextAppService>(CoreTypes.MemoryContextAppService); },
    get models() { return container.get<ModelService>(CoreTypes.ModelService); },
    get notifications() { return container.get<NotificationAppService>(NotificationTypes.NotificationAppService); },
  }))).inSingletonScope();

  container.bind(Symbol.for("WatcherManagementService")).toDynamicValue(ctx => new WatcherManagementService(
    ctx.get(WatcherService), () => container.get(DeviceTypes.ConnectedDeviceAppService), ctx.get(DeviceTypes.ConnectedDeviceRepository),
    ctx.get(CoreTypes.ConfigService), ctx.get(CoreTypes.ContextScopeResolver), ctx.get(WatcherWakeups),
  )).inSingletonScope();

  container.bind(watcherEventIntakeType).toDynamicValue(ctx => ({
    async ingestEvent(event: WatcherEventInput, signal?: AbortSignal) {
      if (ctx.get<ConfigService>(CoreTypes.ConfigService).getOptionalBoolean("watchers.enabled") === false) return;
      if (await ctx.get(WatcherService).ingestEvent(event, signal)) {
        ctx.get(WatcherWakeups).request(event.id, new Date());
      }
    },
  })).inSingletonScope();

  container.bind(CoreTypes.ToolSymbol).to(WatcherTool).inSingletonScope();
  container.bind(WatchersRouter).toSelf().inSingletonScope();
}
