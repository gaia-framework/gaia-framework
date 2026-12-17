import { ContinuityService } from '../../application/continuity/ContinuityService.js';
import { ContinuityStore } from '../persistence/ContinuityStore.js';
import { publishActivity } from '../ActivityPublisher.js';
import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { UserEventDispatcher } from '../../../../core/domain/services/user-events/UserEventDispatcher.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { WorkLookup } from '../../../activity/application/WorkLookup.js';
import type { RunWorkReader } from '../../../../core/application/services/runs/RunWorkReader.js';
import { Activity } from '../../../activity/application/Activity.js';
import { feeds } from '../../../activity/infrastructure/GaiaActivity.js';
import { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import { WorkflowService } from '../../../workflows/application/WorkflowService.js';
import type { NotificationAppService } from '../../../notifications/application/services/notifications/NotificationAppService.js';
import NotificationTypes from '../../../notifications/infrastructure/di/types.js';
import { DelegationTool } from '../ai/DelegationTool.js';
import { DelegationService } from '../../application/DelegationService.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import { IntegrationTypes } from '../../../integrations/infrastructure/di/types.js';
import { operations } from '../../domain/ReleaseOperation.js';
import { ReleaseOperations } from '../operations/ReleaseOperations.js';
import { RepositoryAction } from '../RepositoryAction.js';
import { ReminderDelivery } from '../../../../core/application/services/tasks/ReminderDelivery.js';
import { Reminder } from '../Reminder.js';
import { GaiaEvidence } from '../GaiaEvidence.js';
import { ContextService } from '../../application/ContextService.js';
import { ContextStore } from '../persistence/ContextStore.js';
import { KnexStore } from '../persistence/KnexStore.js';
import { DelegationRouter } from '../api/DelegationRouter.js';

export function registerDelegationModule(container: Container) {
  container.bind(CoreTypes.ToolSymbol).to(DelegationTool).inSingletonScope();
  container
    .bind(DelegationService)
    .toDynamicValue((ctx) => {
      const config = ctx.get<ConfigService>(CoreTypes.ConfigService);
      const value = config.getOptionalString('delegation.mode');
      const mode = value === 'execute' || value === 'observe' || value === 'prepare' ? value : 'off';
      const image = config.getOptionalString('delegation.resolverImage');
      const resolverImage = image && image !== 'disabled' ? image : undefined;
      const githubEnabled =
        !!config.getOptionalBoolean('integrations.github.enabled') &&
        config.getOptionalBoolean('proactiveIntelligence.githubEnabled') !== false;
      const configured = config
        .getOptionalString('delegation.releaseActions')
        ?.split(',')
        .map((x) => x.trim());
      const releaseActions =
        mode === 'execute' && githubEnabled ? operations.filter((k) => configured?.includes(k)) : [];
      const github = new RepositoryAction(
        ctx.get(InsightService),
        ctx.get(IntegrationTypes.IntegrationAppService),
        ctx.get(SharedTypes.GitHubInteractiveCredentialProvider),
        githubEnabled,
        resolverImage,
      );
      const allowReminders =
        mode === 'execute' &&
        !!config.getOptionalBoolean('delegation.reminders') &&
        config.getOptionalBoolean('tools.capabilities.scheduledTasks.enabled') !== false;
      const store = new KnexStore(ctx.get(CoreTypes.KnexClient));
      const frozen = () =>
        config.getOptionalBoolean('workflows.suspendExternalWrites') === true ||
        config.getOptionalBoolean('delegation.suspendWrites') === true;
      const reminders = new Reminder(
        ctx.get(CoreTypes.TaskDefinitionService),
        Date.now,
        async (owner) => allowReminders && !frozen() && !(await store.policy(owner)).frozen,
      );
      return new DelegationService(
        store,
        new GaiaEvidence(
          ctx.get(InsightService),
          ctx.get(WorkflowService),
          ctx.get(CoreTypes.KnexClient),
          reminders,
          github,
          new ReminderDelivery(
            ctx.get(CoreTypes.TaskDefinitionService),
            ctx.get(CoreTypes.TaskDeliveryAttemptRepository),
          ),
          new ReleaseOperations(
            github.access.bind(github),
            store,
            frozen,
            resolverImage,
            async (owner, a) => {
              const insights = ctx.get(InsightService);
              const grants = await insights.delegationRepositories(owner, a);
              if (!a.repositoryGrants?.every((g) => grants.includes(g))) return false;
              if (!a.calendarGrants?.length) return true;
              const calendars = await insights.delegationCalendars(owner);
              return a.calendarGrants.every((g) => calendars.includes(g));
            },
          ),
        ),
        {
          planning: {
            enabled: config.getOptionalBoolean('delegation.planning.enabled') ?? false,
            maxReplans: config.getOptionalNumber('delegation.planning.maxReplansPerProblem') ?? 3,
            shadow: config.getOptionalBoolean('delegation.planning.shadow') ?? false,
          },
          releaseActions,
          releases: releaseActions.length > 0 && !!config.getOptionalBoolean('delegation.releases'),
          resolverAvailable: githubEnabled && !!resolverImage,
          drafts:
            mode === 'execute' &&
            !!config.getOptionalBoolean('delegation.drafts') &&
            !!config.getOptionalBoolean('integrations.github.enabled') &&
            config.getOptionalBoolean('proactiveIntelligence.githubEnabled') !== false,
          reminders: allowReminders,
          selectedReminders: allowReminders && !!config.getOptionalBoolean('delegation.selectedReminders'),
          workflows:
            mode === 'execute' &&
            !!config.getOptionalBoolean('delegation.workflows') &&
            config.getOptionalBoolean('workflows.enabled') !== false,
          mode,
          enabled: mode !== 'off',
          context: mode !== 'off' && !!config.getOptionalBoolean('delegation.context'),
          maxSteps: 16,
        },
        Date.now,
        (owner, a) =>
          publishActivity(
            container.get<UserEventDispatcher>(CoreTypes.UserEventDispatcher),
            container.get<NotificationAppService>(NotificationTypes.NotificationAppService),
            owner,
            a,
            (key) => container.get(ContinuityService).alert(owner, a, key),
          ),
        {
          frozen,
          dailyLimit: config.getOptionalNumber('delegation.dailyChangeLimit') ?? 20,
        },
      );
    })
    .inSingletonScope();
  container
    .bind(Activity)
    .toDynamicValue(
      (ctx) =>
        new Activity(
          ctx.get(DelegationService),
          feeds(container),
          // GaiaEvidence.valid/visible depend only on these fields within one owner.
          (a) => JSON.stringify([a.projectId, a.assistantId, a.calendarGrants, a.repositoryGrants]),
        ),
    )
    .inSingletonScope();
  container
    .bind(ContextStore)
    .toDynamicValue((ctx) => new ContextStore(ctx.get(CoreTypes.KnexClient)))
    .inSingletonScope();
  container
    .bind(ContextService)
    .toDynamicValue((ctx) => new ContextService(ctx.get(ContextStore), ctx.get(DelegationService)))
    .inSingletonScope();
  container
    .bind(WorkLookup)
    .toDynamicValue((ctx) => {
      const runs = ctx.get<RunWorkReader>(CoreTypes.RunWorkReader);
      const service = ctx.get(DelegationService);
      const privateActivity = new Activity(service, feeds(container, runs), (a) =>
        JSON.stringify([a.projectId, a.assistantId, a.calendarGrants, a.repositoryGrants]),
      );
      return new WorkLookup(
        privateActivity,
        runs,
        new ContinuityStore(ctx.get(CoreTypes.KnexClient)),
        ctx.get(InsightService),
        service,
        ctx.get(ContextStore),
      );
    })
    .inSingletonScope();
  container
    .bind(ContinuityService)
    .toDynamicValue(
      (ctx) =>
        new ContinuityService(
          new ContinuityStore(ctx.get(CoreTypes.KnexClient)),
          ctx.get(DelegationService),
          ctx.get(Activity),
          ctx.get(InsightService),
        ),
    )
    .inSingletonScope();
  container
    .bind(DelegationRouter)
    .toDynamicValue(
      (ctx) =>
        new DelegationRouter(
          ctx.get(DelegationService),
          ctx.get(Activity),
          ctx.get(CoreTypes.AuthMiddleware),
          ctx.get(ContextService),
          ctx.get(ContinuityService),
        ),
    )
    .inSingletonScope();
}
