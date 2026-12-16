import { ContinuityService as ActivityContinuity } from '../../../delegation/application/continuity/ContinuityService.js';
import {
  gitHubRepositoryChange,
  gitHubInstallationOwners,
} from '../../../../shared/integrations/github/GitHubRepositoryChange.js';
import { GitHubInsightRefresh } from '../connected/github/GitHubInsightRefresh.js';
import { recordFeedbackReflection } from '../../../../core/infrastructure/persistence/repositories/identity/RecordFeedbackReflection.js';
import { writeInsightChannels } from '../persistence/InsightChannels.js';
import { randomUUID } from 'node:crypto';
import {
  voiceBriefingPolicy,
  type VoiceBriefingPolicy,
} from '../../../../shared/application/chat/VoiceBriefingPolicy.js';
import { dateClarification } from '../../../../shared/application/chat/DateClarification.js';
import { ClarificationPolicy } from '../../application/ClarificationPolicy.js';
import type { UserEventDispatcher } from '../../../../core/domain/services/user-events/UserEventDispatcher.js';
import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { InsightService } from '../../application/InsightService.js';
import { InsightWorker } from '../../application/InsightWorker.js';
import { InsightsRouter } from '../api/InsightsRouter.js';
import { InsightsTool } from '../ai/InsightsTool.js';
import { KnexInsightRepository } from '../persistence/KnexInsightRepository.js';
import { GaiaSources } from '../sources/GaiaSources.js';
import type { InsightSettings } from '../../domain/Insight.js';
import { parseCategories } from '../../domain/CategoryPolicy.js';

const prefix = 'proactiveIntelligence.';

function channelSettings(config: ConfigService) {
  return {
    visibleCategories: parseCategories(config.getOptionalString(prefix + 'visibleCategories') ?? 'all'),
    interruptionCategories: parseCategories(
      config.getOptionalString(prefix + 'interruptionCategories') ?? 'commitment',
    ),
    deliveryEnabled: config.getOptionalBoolean(prefix + 'deliveryEnabled') ?? true,
    notificationsEnabled: config.getOptionalBoolean(prefix + 'notificationsEnabled') ?? true,
    voiceEnabled: config.getOptionalBoolean(prefix + 'voiceEnabled') ?? true,
  };
}

function settings(config: ConfigService): InsightSettings {
  return {
    enabled: config.getOptionalBoolean(prefix + 'enabled') ?? false,
    shadow: config.getOptionalBoolean(prefix + 'shadow') ?? false,
    memoryEnabled: config.getOptionalBoolean(prefix + 'memoryEnabled') ?? true,
    ...channelSettings(config),
    personalizationEnabled: config.getOptionalBoolean(prefix + 'personalizationEnabled') ?? true,
    automaticRemindersEnabled:
      config.getOptionalBoolean('scheduledTasks.enabled') !== false &&
      (config.getOptionalBoolean('tools.capabilities.scheduledTasks.enabled') ??
        config.getOptionalBoolean('tools.defaults.enabled') ??
        true),
    actionsEnabled: config.getOptionalBoolean(prefix + 'actionsEnabled') ?? false,
    model: config.getOptionalString(prefix + 'model') ?? '',
    dailyModelLimit: config.getOptionalNumber(prefix + 'dailyModelLimit') ?? 100,
    dailyNotificationLimit: config.getOptionalNumber(prefix + 'dailyNotificationLimit') ?? 25,
    reconcileIntervalMs: config.getOptionalNumber(prefix + 'reconcileIntervalMs') ?? 60000,
  };
}

export function registerInsightsModule(container: Container) {
  container
    .bind(gitHubRepositoryChange)
    .toDynamicValue(
      (ctx) =>
        new GitHubInsightRefresh(
          ctx.get(CoreTypes.KnexClient),
          ctx.get(CoreTypes.ConfigService),
          ctx.get(gitHubInstallationOwners, { optional: true }),
        ),
    )
    .inSingletonScope();
  container
    .bind(dateClarification)
    .toDynamicValue(
      (ctx) =>
        new ClarificationPolicy(
          settings(ctx.get(CoreTypes.ConfigService)),
          (userId) => container.get(KnexInsightRepository).account(userId),
          (input) => container.get(GaiaSources).clarificationScope(input),
        ),
    )
    .inSingletonScope();
  container.bind<VoiceBriefingPolicy>(voiceBriefingPolicy).toConstantValue({
    enabled: (userId) => container.get(InsightService).briefingEnabled(userId),
  });
  container.bind(CoreTypes.ToolSymbol).to(InsightsTool).inSingletonScope();
  container.bind(CoreTypes.MemoryChangeListener).toConstantValue({
    async changed(userId: string) {
      try {
        if (
          container
            .get<ConfigService>(CoreTypes.ConfigService)
            .getOptionalBoolean('proactiveIntelligence.enabled')
        ) {
          await container.get(KnexInsightRepository).request(userId, Date.now());
        }
      } catch {
        // A missed hint is recovered by the periodic SQL sweep. Never retry an already committed memory write.
      }
    },
  });
  container
    .bind(KnexInsightRepository)
    .toDynamicValue(
      (ctx) =>
        new KnexInsightRepository(
          ctx.get(CoreTypes.KnexClient),
          async (userId, reason) => {
            const config = container.get<ConfigService>(CoreTypes.ConfigService);
            if (
              !config.getOptionalBoolean(prefix + 'enabled') ||
              config.getOptionalBoolean(prefix + 'shadow') !== false
            )
              return;
            const id = randomUUID();
            const now = new Date();
            // The SQL change is authoritative. Legacy clients skip this optional
            // family, and a missed hint is recovered by foreground reconciliation.
            try {
              await container.get<UserEventDispatcher>(CoreTypes.UserEventDispatcher).dispatch(
                {
                  userId,
                  id,
                  family: 'insight',
                  type: 'insight.changed',
                  aggregateType: 'insight',
                  aggregateId: id,
                  payloadVersion: 1,
                  payload: { reason },
                  createdAt: now,
                  occurredAt: now,
                },
                { awaitDelivery: false },
              );
            } catch {
              container
                .get<import('../../../../core/domain/ports/services/LoggerService.js').LoggerService>(
                  CoreTypes.LoggerService,
                )
                .warn('[Insights] Refresh hint was unavailable');
            }
          },
          (tx, event) => recordFeedbackReflection(tx, event, container.get(CoreTypes.ConfigService)),
          writeInsightChannels,
        ),
    )
    .inSingletonScope();
  container
    .bind(GaiaSources)
    .toDynamicValue((ctx) => new GaiaSources(container, settings(ctx.get(CoreTypes.ConfigService))))
    .inSingletonScope();
  container
    .bind(InsightService)
    .toDynamicValue(
      (ctx) =>
        new InsightService(
          ctx.get(KnexInsightRepository),
          ctx.get(GaiaSources),
          settings(ctx.get(CoreTypes.ConfigService)),
          Date.now,
          () => container.get(ActivityContinuity),
        ),
    )
    .inSingletonScope();
  container
    .bind(InsightWorker)
    .toDynamicValue(
      (ctx) =>
        new InsightWorker(
          ctx.get(KnexInsightRepository),
          ctx.get(GaiaSources),
          settings(ctx.get(CoreTypes.ConfigService)),
          Date.now,
          ctx.get(CoreTypes.MetricsService),
        ),
    )
    .inSingletonScope();
  container
    .bind(InsightsRouter)
    .toDynamicValue((ctx) => new InsightsRouter(ctx.get(InsightService)))
    .inSingletonScope();
}
