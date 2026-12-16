import { assertOriginalRecoveryOwnedConfigurationStartup } from '../../shared/runtime/RecoverySourceConfigurationClient.js';
import { Container } from 'inversify';
import type { RunLifecycleLookup } from '../../shared/application/services/runs/RunLifecycleLookup.js';
import type { RunRepository } from '../../core/domain/ports/repositories/runs/RunRepository.js';
import type { RunCancellationBus } from '../../core/domain/services/runs/RunCancellationBus.js';
import type { RunExecutionSnapshotRepository } from '../../core/domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import { RootTypes } from './types.js';
import { WebSocketAdapter } from '../websockets/adapters/WebSocketAdapter.js';
import { WSAdapter } from '../websockets/adapters/ws/WSAdapter.js';
import { WebsocketLocalAgentResponseCommand } from '../websockets/commands/localagent/WebsocketLocalAgentResponseCommand.js';
import { WebsocketRealtimeCommand } from '../websockets/commands/realtime/WebsocketRealtimeCommand.js';
import { WebsocketRealtimeTranslationCommand } from '../websockets/commands/realtime/WebsocketRealtimeTranslationCommand.js';
import { WebSocketControllerImpl } from '../websockets/controllers/WebSocketControllerImpl.js';
import { WebSocketLocalAgentHandler } from '../websockets/handlers/api/WebSocketLocalAgentHandler.js';
import { WebSocketRealtimeHandler } from '../websockets/handlers/api/WebSocketRealtimeHandler.js';
import { WebsocketLocalAgentResponseHandler } from '../websockets/handlers/localagent/WebsocketLocalAgentResponseHandler.js';
import { WebsocketRealtimeInputHandler } from '../websockets/handlers/realtime/WebsocketRealtimeInputHandler.js';
import { WebsocketCommandDispatcher } from '../websockets/dispatchers/WebsocketCommandDispatcher.js';
import { WebSocketMediator } from '../websockets/mediators/WebsocketMediator.js';
import { WebSocketMessageRouter } from '../websockets/routing/WebSocketMessageRouter.js';
import { WebSocketAuthService } from '../websockets/services/auth/WebSocketAuthService.js';
import { WebSocketController } from '../websockets/controllers/WebSocketController.js';
import { WebSocketServer } from '../websockets/WebSocketServer.js';
import { AuthMiddlewareImpl } from '../api/v1/middleware/AuthMiddlewareImpl.js';
import type { AuthMiddleware } from '../../core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import { AdminAuthorizationMiddlewareImpl } from '../api/v1/middleware/AdminAuthorizationMiddlewareImpl.js';
import CoreTypes from '../../core/infrastructure/di/types.js';
import { SharedTypes } from '../../shared/di/types.js';
import type { AuthorizationMiddleware } from '../../shared/http/HttpMiddleware.js';
import { MetricsService } from '../../core/domain/ports/metrics/MetricsService.js';
import { TelemetryMetricsService } from '../../core/infrastructure/services/telemetry/TelemetryMetricsService.js';
import { registerCore } from '../../core/infrastructure/di/index.js';
import { registerAdminModule } from '../../modules/admin/infrastructure/di/index.js';
import { registerAuthModule } from '../../modules/auth/infrastructure/di/index.js';
import { registerNotificationsModule } from '../../modules/notifications/infrastructure/di/index.js';
import { registerUserModule } from '../../modules/user/infrastructure/di/index.js';
import { WebSocketConnectionContextServiceImpl } from '../websockets/services/connections/WebSocketConnectionContextServiceImpl.js';
import { WebSocketConnectionContextStore } from '../websockets/store/WebSocketConnectionContextStore.js';
import { WebSocketScheduledTaskLiveDeliveryService } from '../websockets/services/delivery/WebSocketScheduledTaskLiveDeliveryService.js';
import {
    DistributedScheduledTaskLiveDeliveryService,
    type DistributedScheduledTaskLiveDeliveryHost,
} from '../websockets/services/delivery/DistributedScheduledTaskLiveDeliveryService.js';
import { InMemoryUserSessionPresenceService } from '../websockets/services/presence/InMemoryUserSessionPresenceService.js';
import { RedisUserSessionPresenceService } from '../websockets/services/presence/RedisUserSessionPresenceService.js';
import { UserSessionSocketStore } from '../websockets/store/UserSessionSocketStore.js';
import { UserSessionWebSocketController } from '../websockets/controllers/UserSessionWebSocketController.js';
import { ConfigService } from '@gaia-framework/config';
import { HttpMetricsMiddleware } from '../api/v1/middleware/HttpMetricsMiddleware.js';
import { registerIntegrationsModule } from '../../modules/integrations/infrastructure/di/index.js';
import { DatabaseClient } from '../persistence/client/DatabaseClient.js';
import { KnexDatabaseClient } from '../persistence/client/knex/KnexDatabaseClient.js';
import { registerWebhooksModule } from '../../modules/webhooks/infrastructure/di/index.js';
import { registerExecutionsModule } from '../../modules/executions/infrastructure/di/index.js';
import { registerWorkspacesModule } from '../../modules/workspaces/infrastructure/di/index.js';
import { registerWorkspaceMachineManagement } from './registerWorkspaceMachineManagement.js';
import { registerDevicesModule } from '../../modules/devices/infrastructure/di/index.js';
import { registerDelegationModule } from '../../modules/delegation/infrastructure/di/index.js';
import { registerInsightsModule } from '../../modules/proactive-intelligence/infrastructure/di/index.js';
import { registerWatchersModule } from '../../modules/watchers/infrastructure/di/index.js';
import { registerWorkflowsModule } from '../../modules/workflows/infrastructure/di/index.js';
import { WebsocketRunnerAgentResponseHandler } from '../websockets/handlers/runner/WebsocketRunnerAgentResponseHandler.js';
import { WebSocketBotDeliveryResponseHandler } from '../websockets/handlers/bot/WebSocketBotDeliveryResponseHandler.js';
import { WebsocketRunnerAgentCommand } from '../websockets/commands/runner/WebsocketRunnerAgentCommand.js';
import { registerDatabaseClient } from "./registerDatabaseClient.js";
import { GaiaPromptTemplates } from "../../core/domain/models/prompts/GaiaPromptTemplates.js";
import { getBundledGaiaPromptTemplates } from "../../core/infrastructure/prompts/GaiaPromptTemplateLoader.js";
import { registerCodeReviewModule } from "../../modules/code-review/infrastructure/di/index.js";
import type { CodeReviewGitHubInstallationService } from "../../modules/code-review/application/ports/CodeReviewGitHubInstallationService.js";
import { CodeReviewApplicationTypes } from "../../modules/code-review/application/di/types.js";
import { IntegrationCodeReviewGitHubInstallationService } from "../integrations/IntegrationCodeReviewGitHubInstallationService.js";
import type { UserAppService } from "../../modules/user/application/services/UserAppService.js";
import UserTypes from "../../modules/user/infrastructure/di/types.js";
import type { CodeReviewServiceUserAuthority } from "../../modules/code-review/application/ports/CodeReviewServiceUserAuthority.js";
import { UserCodeReviewServiceUserAuthority } from "../../modules/code-review/infrastructure/services/UserCodeReviewServiceUserAuthority.js";
import { registerSocketInvocationRouters } from './registerSocketInvocationRouters.js';
import { RealtimeMediaControlBridge } from "../../shared/application/services/media/RealtimeMediaControlBridge.js";
import { RealtimeMediaRuleEffectBridge } from "../../shared/application/services/media/RealtimeMediaRuleEffectBridge.js";
import { registerRealtimeMediaModule } from "../../modules/realtime-media/infrastructure/di/index.js";
import type { RedisClientManager } from "../../shared/cache/redis/RedisClientManager.js";
import type { LoggerService } from '../../core/domain/ports/services/LoggerService.js';
import { resolveGaiaRuntimeProfile } from "../runtime/GaiaRuntimeProfile.js";
import type { ScheduledTaskLiveDeliveryService } from "../../core/domain/ports/services/scheduling/ScheduledTaskLiveDeliveryService.js";
import type { RateLimitStoreFactory } from "../../shared/http/RateLimitStoreFactory.js";
import { MemoryRateLimitStoreFactory } from "../server/rateLimiting/MemoryRateLimitStoreFactory.js";
import { RedisRateLimitStoreFactory } from "../server/rateLimiting/RedisRateLimitStoreFactory.js";
import type { OperationsStatusService } from '../../shared/interfaces/OperationsStatusService.js';
import { GaiaOperationsStatusService } from '../runtime/GaiaOperationsStatusService.js';
import type { DatabaseUnitOfWork } from '../../shared/persistence/DatabaseUnitOfWork.js';
import { KnexDatabaseUnitOfWork } from '../../shared/persistence/knex/KnexDatabaseUnitOfWork.js';

export function createContainer(
    configService: ConfigService,
    promptTemplates: GaiaPromptTemplates = getBundledGaiaPromptTemplates(),
): Container {
    assertOriginalRecoveryOwnedConfigurationStartup(configService);
    const container = new Container();

    container.bind<ConfigService>(CoreTypes.ConfigService).toConstantValue(configService);
    container.bind<GaiaPromptTemplates>(CoreTypes.GaiaPromptTemplates).toConstantValue(promptTemplates);
    registerDatabaseClient(container, configService);
    container.bind<DatabaseUnitOfWork>(SharedTypes.DatabaseUnitOfWork)
        .to(KnexDatabaseUnitOfWork)
        .inSingletonScope();
    container.bind<MetricsService>(CoreTypes.MetricsService).to(TelemetryMetricsService).inSingletonScope();

    container.bind<AuthMiddleware>(CoreTypes.AuthMiddleware).to(AuthMiddlewareImpl).inSingletonScope();
    container.bind<AuthorizationMiddleware>(SharedTypes.AdminAuthorizationMiddleware)
        .to(AdminAuthorizationMiddlewareImpl)
        .inSingletonScope();
    container.bind<HttpMetricsMiddleware>(RootTypes.HttpMetricsMiddleware).to(HttpMetricsMiddleware).inSingletonScope();
    container.bind<OperationsStatusService>(SharedTypes.OperationsStatusService)
        .to(GaiaOperationsStatusService)
        .inSingletonScope();

    container.bind<WebSocketAdapter>(RootTypes.WebSocketAdapter).to(WSAdapter).inSingletonScope();
    container.bind<WebSocketServer>(RootTypes.WebsocketServer).to(WebSocketServer).inSingletonScope();
    container.bind<WebSocketMediator>(RootTypes.WebSocketMediator).to(WebSocketMediator).inSingletonScope();
    container.bind<WebSocketConnectionContextStore>(RootTypes.WebSocketConnectionContextStore).to(WebSocketConnectionContextStore).inSingletonScope();
    container.bind<UserSessionSocketStore>(RootTypes.UserSessionSocketStore).to(UserSessionSocketStore).inSingletonScope();
    container.bind<WebSocketConnectionContextServiceImpl>(CoreTypes.ConnectionContextService).to(WebSocketConnectionContextServiceImpl).inSingletonScope();
    container.bind<DatabaseClient>(RootTypes.DatabaseClient).to(KnexDatabaseClient).inSingletonScope();

    container.bind<WebSocketController>(RootTypes.WebSocketController).to(WebSocketControllerImpl).inSingletonScope();
    container.bind<UserSessionWebSocketController>(RootTypes.UserSessionWebSocketController).to(UserSessionWebSocketController).inSingletonScope();
    container.bind<WebsocketRealtimeCommand>(RootTypes.WebsocketCommandOption).to(WebsocketRealtimeCommand).inSingletonScope();
    container.bind<WebsocketRealtimeTranslationCommand>(RootTypes.WebsocketCommandOption).to(WebsocketRealtimeTranslationCommand).inSingletonScope();
    container.bind<WebsocketLocalAgentResponseCommand>(RootTypes.WebsocketCommandOption).to(WebsocketLocalAgentResponseCommand).inSingletonScope();
    container.bind<WebsocketRunnerAgentCommand>(RootTypes.WebsocketCommandOption).to(WebsocketRunnerAgentCommand).inSingletonScope();

    container.bind<WebSocketAuthService>(RootTypes.WebSocketAuthService).to(WebSocketAuthService).inSingletonScope();

    container.bind<WebsocketCommandDispatcher>(RootTypes.WebsocketCommandManager).to(WebsocketCommandDispatcher).inSingletonScope();

    container.bind<WebSocketRealtimeHandler>(RootTypes.WebsocketRealtimeHandler).to(WebSocketRealtimeHandler).inSingletonScope();
    container.bind<WebSocketLocalAgentHandler>(RootTypes.WebSocketLocalAgentHandler).to(WebSocketLocalAgentHandler).inSingletonScope();
    container.bind<WebsocketRealtimeInputHandler>(RootTypes.WebsocketRealtimeInputHandler).to(WebsocketRealtimeInputHandler).inSingletonScope();
    container.bind<WebsocketLocalAgentResponseHandler>(RootTypes.WebsocketAgentResponseHandler).to(WebsocketLocalAgentResponseHandler).inSingletonScope();
    container.bind<WebsocketRunnerAgentResponseHandler>(RootTypes.WebSocketRunnerAgentResponseHandler).to(WebsocketRunnerAgentResponseHandler).inSingletonScope();
    container.bind<WebSocketBotDeliveryResponseHandler>(RootTypes.WebSocketBotDeliveryResponseHandler)
        .to(WebSocketBotDeliveryResponseHandler)
        .inSingletonScope();

    container.bind(RootTypes.WebSocketVoiceHandler).to(WebSocketVoiceHandler).inSingletonScope();
    container.bind<WebSocketMessageRouter>(RootTypes.WebSocketMessageRouter).to(WebSocketMessageRouter).inSingletonScope();

    registerCore(container);
    registerUserModule(container);
    registerNotificationsModule(container);
    registerAuthModule(container);
    registerIntegrationsModule(container);
    container.bind<CodeReviewGitHubInstallationService>(CodeReviewApplicationTypes.CodeReviewGitHubInstallationService)
        .to(IntegrationCodeReviewGitHubInstallationService)
        .inSingletonScope();
    container.bind<CodeReviewServiceUserAuthority>(CodeReviewApplicationTypes.CodeReviewServiceUserAuthority)
        .toDynamicValue(context => new UserCodeReviewServiceUserAuthority(
            context.get<UserAppService>(UserTypes.UserAppService),
        ))
        .inSingletonScope();
    registerCodeReviewModule(container);
    registerAdminModule(container);
    registerExecutionsModule(container);
    registerWebhooksModule(container);
    container.bind<RunLifecycleLookup>(SharedTypes.RunLifecycleLookup).toDynamicValue(context => ({
        subscribeCancellation(runId, listener) {
            return context.get<RunCancellationBus>(CoreTypes.RunCancellationBus).subscribe(runId, listener);
        },
        async getWorkspaceComputerId(runId, userId) {
            const run = await context.get<RunRepository>(CoreTypes.RunRepository).getById(runId);
            if (!run || run.userId !== userId) throw new Error('Controlling Run not found');
            const snapshot = await context.get<RunExecutionSnapshotRepository>(CoreTypes.RunExecutionSnapshotRepository).getByRunId(runId);
            if (!snapshot) throw new Error('Controlling Run execution snapshot is unavailable');
            return snapshot.input.computerId;
        },
        async getRunState(runId, userId) {
            const repository = context.get<RunRepository>(CoreTypes.RunRepository);
            if (repository.getRunState) return repository.getRunState(runId, userId);
            const run = await repository.getById(runId);
            if (!run || run.userId !== userId) return null;
            return { conversationId: run.conversationId, status: run.status, statusDetail: run.statusDetail,
                cancelRequestedAt: run.cancelRequestedAt };
        },
    })).inSingletonScope();
    registerWorkspacesModule(container);
    container.bind<RealtimeMediaControlBridge>(SharedTypes.RealtimeMediaControlBridge)
        .toConstantValue(new RealtimeMediaControlBridge());
    container.bind<RealtimeMediaRuleEffectBridge>(SharedTypes.RealtimeMediaRuleEffectBridge)
        .toConstantValue(new RealtimeMediaRuleEffectBridge());
    registerDevicesModule(container);
    registerInsightsModule(container);
    registerDelegationModule(container);
    registerWatchersModule(container);
    registerWorkflowsModule(container);
    registerRealtimeMediaModule(container);

    registerSocketInvocationRouters(container, configService);
    registerWorkspaceMachineManagement(container, configService, resolveGaiaRuntimeProfile(configService).hostsApi);
    container.bind<RateLimitStoreFactory>(SharedTypes.RateLimitStoreFactory)
        .toDynamicValue(context => {
            if (configService.getString("runtime.rateLimiting.provider") === "memory") {
                return new MemoryRateLimitStoreFactory();
            }

            return new RedisRateLimitStoreFactory(
                context.get<RedisClientManager>(CoreTypes.RedisClientManager),
                configService,
            );
        })
        .inSingletonScope();

    if (configService.getBoolean('cache.redis.enabled')) {
        container.bind(CoreTypes.UserSessionPresenceService).to(RedisUserSessionPresenceService).inSingletonScope();
    } else {
        container.bind(CoreTypes.UserSessionPresenceService).to(InMemoryUserSessionPresenceService).inSingletonScope();
    }

    container.unbind(CoreTypes.ScheduledTaskLiveDeliveryService);
    container.bind(WebSocketScheduledTaskLiveDeliveryService).toSelf().inSingletonScope();

    if (resolveGaiaRuntimeProfile(configService).distributed) {
        container.bind<DistributedScheduledTaskLiveDeliveryHost>(RootTypes.DistributedScheduledTaskLiveDeliveryHost)
            .toDynamicValue(context => new DistributedScheduledTaskLiveDeliveryService(
                context.get<RedisClientManager>(CoreTypes.RedisClientManager),
                context.get<LoggerService>(CoreTypes.LoggerService),
                context.get(WebSocketScheduledTaskLiveDeliveryService),
                resolveGaiaRuntimeProfile(configService),
                configService,
                context.get<MetricsService>(CoreTypes.MetricsService),
            ))
            .inSingletonScope();
        container.bind<ScheduledTaskLiveDeliveryService>(CoreTypes.ScheduledTaskLiveDeliveryService)
            .toDynamicValue(context => context.get<DistributedScheduledTaskLiveDeliveryService>(
                RootTypes.DistributedScheduledTaskLiveDeliveryHost,
            ))
            .inSingletonScope();
    } else {
        container.bind<ScheduledTaskLiveDeliveryService>(CoreTypes.ScheduledTaskLiveDeliveryService)
            .toDynamicValue(context => context.get(WebSocketScheduledTaskLiveDeliveryService))
            .inSingletonScope();
    }

    return container;
}

import { WebSocketVoiceHandler } from '../websockets/handlers/api/WebSocketVoiceHandler.js';
