import { WorkflowTelemetry } from '../runtime/WorkflowTelemetry.js';
import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type { ScheduledTaskWakeupScheduler } from '../../../../core/domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js';
import { InMemoryScheduledTaskWakeupScheduler } from '../../../../core/infrastructure/services/tasks/InMemoryScheduledTaskWakeupScheduler.js';
import { BullMQScheduledTaskWakeupScheduler } from '../../../../core/infrastructure/services/tasks/BullMQScheduledTaskWakeupScheduler.js';
import { resolveHostModeFromBullmqDurability } from '../../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js';
import { WorkflowService } from '../../application/WorkflowService.js';
import { WorkflowStepExecutor } from '../../application/WorkflowStepExecutor.js';
import { TemporalProjectionActivities } from '../../application/TemporalProjectionActivities.js';
import { KnexWorkflowRepository } from '../persistence/KnexWorkflowRepository.js';
import { GaiaWorkflowEffects, createGaiaWorkflowEffects } from '../execution/GaiaWorkflowEffects.js';
import { WorkflowBindingService } from '../triggers/WorkflowBindingService.js';
import { IntegrationTypes } from '../../../integrations/infrastructure/di/types.js';
import { githubSourceAccess } from '../triggers/GitHubWorkflowSource.js';
import { WorkflowCapabilityCatalog } from '../execution/WorkflowCapabilityCatalog.js';
import { WorkflowCapabilitiesRouter } from '../api/WorkflowCapabilitiesRouter.js';
import { WorkflowExecutionsRouter } from '../api/WorkflowExecutionsRouter.js';
import { WorkflowsRouter } from '../api/WorkflowsRouter.js';
import { ToolOperationsRouter } from '../api/ToolOperationsRouter.js';
import { readWorkflowProfiles } from '../runtime/WorkflowProfiles.js';
import { workflowWakeups } from '../runtime/WorkflowHost.js';
import { WorkflowTool } from '../ai/WorkflowTool.js';

export function registerWorkflowsModule(container: Container): void {
  container.bind(CoreTypes.ToolSymbol).to(WorkflowTool).inSingletonScope();
  const config = () => container.get<ConfigService>(CoreTypes.ConfigService);
  const logger = () => container.get<LoggerService>(CoreTypes.LoggerService);
  container
    .bind<ScheduledTaskWakeupScheduler>(workflowWakeups)
    .toDynamicValue(() =>
      resolveHostModeFromBullmqDurability(config()) === 'dedicated-worker'
        ? new BullMQScheduledTaskWakeupScheduler(config(), logger(), undefined, undefined, '-workflows')
        : new InMemoryScheduledTaskWakeupScheduler(logger()),
    )
    .inSingletonScope();

  container
    .bind(WorkflowTelemetry)
    .toDynamicValue(
      (ctx) =>
        new WorkflowTelemetry(
          config().getOptionalBoolean('logging.providers.otel.enabled') ? ctx.get(CoreTypes.MetricsService) : undefined,
        ),
    )
    .inSingletonScope();
  container
    .bind(KnexWorkflowRepository)
    .toDynamicValue((ctx) => new KnexWorkflowRepository(ctx.get(CoreTypes.KnexClient), ctx.get(WorkflowTelemetry)))
    .inSingletonScope();
  container
    .bind(GaiaWorkflowEffects)
    .toDynamicValue(() => createGaiaWorkflowEffects(container))
    .inSingletonScope();
  container.bind(Symbol.for('WorkflowToolApprovalAuthority')).toDynamicValue(() => container.get(GaiaWorkflowEffects));
  container
    .bind(WorkflowService)
    .toDynamicValue(
      (ctx) =>
        new WorkflowService(
          ctx.get(KnexWorkflowRepository),
          ctx.get(GaiaWorkflowEffects),
          readWorkflowProfiles(config()),
          (id) => {
            const scheduler = container.get<ScheduledTaskWakeupScheduler>(workflowWakeups);
            void scheduler.upsertTask({ id: 'workflow-' + id, nextTriggerAt: new Date() }).catch(() => {
              logger().warn('Workflow wakeup deferred to SQL recovery');
            });
          },
        ),
    )
    .inSingletonScope();
  container
    .bind(WorkflowBindingService)
    .toDynamicValue(
      (ctx) =>
        new WorkflowBindingService(
          ctx.get(CoreTypes.KnexClient),
          ctx.get(WorkflowService),
          readWorkflowProfiles(config()),
          {
            authorizeGitHub: githubSourceAccess(ctx.get(IntegrationTypes.GitHubAppUserAuthorizationService)),
          },
        ),
    )
    .inSingletonScope();
  container
    .bind(WorkflowStepExecutor)
    .toDynamicValue(
      (ctx) =>
        new WorkflowStepExecutor(
          ctx.get(KnexWorkflowRepository),
          ctx.get(GaiaWorkflowEffects),
          ctx.get(WorkflowTelemetry),
        ),
    )
    .inSingletonScope();
  container
    .bind(TemporalProjectionActivities)
    .toDynamicValue(
      (ctx) => new TemporalProjectionActivities(ctx.get(KnexWorkflowRepository), ctx.get(WorkflowStepExecutor)),
    )
    .inSingletonScope();
  container
    .bind(WorkflowsRouter)
    .toDynamicValue((ctx) => new WorkflowsRouter(ctx.get(WorkflowService), ctx.get(WorkflowBindingService)));
  container
    .bind(WorkflowExecutionsRouter)
    .toDynamicValue((ctx) => new WorkflowExecutionsRouter(ctx.get(WorkflowService)));
  container.bind(ToolOperationsRouter).toDynamicValue((ctx) => new ToolOperationsRouter(ctx.get(GaiaWorkflowEffects)));
  container.bind(WorkflowCapabilitiesRouter).toDynamicValue(
    () =>
      new WorkflowCapabilitiesRouter(
        new WorkflowCapabilityCatalog(
          readWorkflowProfiles(config()),
          () => container.get(CoreTypes.ToolRegistry),
          () => container.get(GaiaWorkflowEffects),
          config(),
        ),
      ),
  );
}
