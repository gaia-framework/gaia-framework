import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { Knex } from 'knex';
import type { MetricsService } from '../../core/domain/ports/metrics/MetricsService.js';
import type { LoggerService } from '../../core/domain/ports/services/LoggerService.js';
import type { ToolInvocationCoordinator } from '../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import CoreTypes from '../../core/infrastructure/di/types.js';
import type { RoutedSocketInvocationRouter, RoutedSocketScope } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceGuiDeliveryAuthorization } from '../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import type { RedisClientManager } from '../../shared/cache/redis/RedisClientManager.js';
import { SharedTypes } from '../../shared/di/types.js';
import { SocketInvocationRouterRegistry } from '../routing/SocketInvocationRouterRegistry.js';
import { resolveGaiaRuntimeProfile } from '../runtime/GaiaRuntimeProfile.js';
import { RootTypes } from './types.js';

export function registerSocketInvocationRouters(container: Container, config: ConfigService): void {
  const routers = new SocketInvocationRouterRegistry({ config,
    workspaceMetadata: () => container.get<Knex>(SharedTypes.KnexClient),
    guiDelivery: {
      authorize: (request, mode) => container.get<WorkspaceGuiDeliveryAuthorization>(SharedTypes.WorkspaceGuiDeliveryAuthorization).authorize(request, mode),
      beginActivity: (binding, activity) => container.get<WorkspaceGuiDeliveryAuthorization>(SharedTypes.WorkspaceGuiDeliveryAuthorization).beginActivity!(binding, activity),
      settleActivity: (binding, activity) => container.get<WorkspaceGuiDeliveryAuthorization>(SharedTypes.WorkspaceGuiDeliveryAuthorization).settleActivity!(binding, activity),
    },
    coordinator: () => container.get<ToolInvocationCoordinator>(CoreTypes.ToolInvocationCoordinator),
    redis: () => ({
      redis: container.get<RedisClientManager>(CoreTypes.RedisClientManager),
      knex: container.get<Knex>(SharedTypes.KnexClient),
      profile: resolveGaiaRuntimeProfile(config),
      logger: container.get<LoggerService>(CoreTypes.LoggerService),
      metrics: container.get<MetricsService>(CoreTypes.MetricsService),
    }),
  });
  container.bind<SocketInvocationRouterRegistry>(RootTypes.SocketInvocationRouterRegistry).toConstantValue(routers);
  const bindings: ReadonlyArray<readonly [symbol, RoutedSocketScope]> = [
    [SharedTypes.ConnectedDeviceCommandRouter, 'connected-device'],
    [SharedTypes.WorkspaceRunnerInvocationRouter, 'workspace-runner'],
    [SharedTypes.WorkspaceMachineInvocationRouter, 'workspace-machine'],
    [SharedTypes.BotDeliveryInvocationRouter, 'bot-delivery'],
  ];
  for (const [type, scope] of bindings) {
    container.bind<RoutedSocketInvocationRouter>(type).toDynamicValue(() => routers.get(scope)).inSingletonScope();
  }
}
