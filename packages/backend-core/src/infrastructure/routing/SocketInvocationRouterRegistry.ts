import type { ConfigService } from '@gaia-framework/config';
import type { Knex } from 'knex';
import type { MetricsService } from '../../core/domain/ports/metrics/MetricsService.js';
import type { LoggerService } from '../../core/domain/ports/services/LoggerService.js';
import type { ToolInvocationCoordinator } from '../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { RoutedSocketInvocationRouter, RoutedSocketScope } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceGuiDeliveryAuthorization } from '../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import type { RedisClientManager } from '../../shared/cache/redis/RedisClientManager.js';
import type { GaiaRuntimeProfile } from '../runtime/GaiaRuntimeProfile.js';
import { KnexRoutedInvocationMetadataStore, type RoutedInvocationTable } from './KnexRoutedInvocationMetadataStore.js';
import { LocalSocketInvocationRouter } from './LocalSocketInvocationRouter.js';
import { RedisRoutedSocketInvocationRouter } from './RedisRoutedSocketInvocationRouter.js';

const metadataTables: Readonly<Record<RoutedSocketScope, RoutedInvocationTable>> = {
  'connected-device': 'connected_device_routed_invocations',
  'workspace-runner': 'workspace_routed_invocations',
  'workspace-machine': 'workspace_machine_routed_invocations',
  'bot-delivery': 'bot_delivery_routed_invocations',
};

interface RedisRoutingDependencies {
  readonly redis: RedisClientManager;
  readonly knex: Knex;
  readonly profile: GaiaRuntimeProfile;
  readonly logger: LoggerService;
  readonly metrics?: MetricsService;
}

interface SocketInvocationRouterDependencies {
  readonly config: ConfigService;
  readonly coordinator: () => ToolInvocationCoordinator;
  readonly guiDelivery?: WorkspaceGuiDeliveryAuthorization;
  readonly workspaceMetadata?: () => Knex;
  readonly redis: () => RedisRoutingDependencies;
}

/** Owns only resolved routers; local routing never resolves Redis or SQL dependencies. */
export class SocketInvocationRouterRegistry {
  private readonly routers = new Map<RoutedSocketScope, RoutedSocketInvocationRouter>();
  private stopping?: Promise<void>;

  constructor(private readonly dependencies: SocketInvocationRouterDependencies) {}

  get(scope: RoutedSocketScope): RoutedSocketInvocationRouter {
    if (this.stopping) throw new Error('Socket invocation routing is draining');
    const existing = this.routers.get(scope);
    if (existing) return existing;
    const router = this.create(scope);
    this.routers.set(scope, router);
    return router;
  }

  stop(): Promise<void> {
    this.stopping ??= this.stopResolved();
    return this.stopping;
  }

  private create(scope: RoutedSocketScope): RoutedSocketInvocationRouter {
    const { config, coordinator } = this.dependencies;
    const provider = config.getString('runtime.routing.provider');
    const guiDelivery = scope === 'workspace-runner' ? this.dependencies.guiDelivery : undefined;
    const workspaceMetadata = this.dependencies.workspaceMetadata;
    if (provider === 'local') return new LocalSocketInvocationRouter(coordinator(), scope, guiDelivery,
      scope === 'workspace-runner' && workspaceMetadata
        ? () => new KnexRoutedInvocationMetadataStore(workspaceMetadata(), 'workspace_routed_invocations') : undefined);
    if (provider !== 'redis') throw new Error('Unsupported socket invocation routing provider');
    const { redis, knex, profile, logger, metrics } = this.dependencies.redis();

    return new RedisRoutedSocketInvocationRouter(scope, coordinator(), redis, profile, config, logger,
      new KnexRoutedInvocationMetadataStore(knex, metadataTables[scope]), metrics, guiDelivery);
  }

  private async stopResolved(): Promise<void> {
    const results = await Promise.allSettled([...this.routers.values()].map(router => router.stop()));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Socket routing drain failed');
  }
}
