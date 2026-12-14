import { dateClarification, type DateClarification } from '../../../shared/application/chat/DateClarification.js';
import { startIdentityReflectionHost } from './startIdentityReflectionHost.js';
import type { MemoryChangeListener } from '../../../core/domain/ports/services/MemoryChangeListener.js';
import type { Knex } from 'knex';
import { subscribeMemoryWork } from '../../../core/infrastructure/persistence/repositories/memory/MemoryWorkNotification.js';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import type { LLMProviderRegistry } from '../../../core/domain/ports/ai/llm/LLMProviderRegistry.js';
import type { CognitiveMemoryStore } from '../../../core/domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { MemoryConsolidation } from '../../../core/application/services/memory/MemoryConsolidation.js';
import { MemoryExtractionProvider } from '../../../core/infrastructure/ai/memory/MemoryExtractionProvider.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';

export async function startMemoryConsolidationHost(mode: 'inline' | 'dedicated-worker' = 'inline') {
  const reflection = startIdentityReflectionHost(mode);
  try {
    const consolidation = await startOwnerMemoryHost(mode);
    if (!reflection) return consolidation;
    return { async stop() { await Promise.all([reflection.stop(), consolidation?.stop()]); } };
  } catch (error) {
    await reflection?.stop();
    throw error;
  }
}

async function startOwnerMemoryHost(mode: 'inline' | 'dedicated-worker') {
  const container = getActiveContainer();
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  if ((config.getOptional<string>('memory.consolidation.hostMode') ?? 'inline') !== mode) return null;
  const model = config.getOptional<string>('memory.consolidation.model');
  if (!config.getOptionalBoolean('memory.consolidation.enabled') || !model) return null;
  const log = container.get<LoggerService>(CoreTypes.LoggerService);
  const dates = config.getOptionalBoolean('proactiveIntelligence.enabled')
    ? container.get<DateClarification>(dateClarification, { optional: true }) : undefined;
  const eligibleSince = dates?.eligibleSince?.bind(dates);
  const service = new MemoryConsolidation(
    container.get<CognitiveMemoryStore>(CoreTypes.CognitiveMemoryStore),
    new MemoryExtractionProvider(container.get<LLMProviderRegistry>(CoreTypes.LLMProviderRegistry), model),
    Date.now,
    {
      clockGrant: eligibleSince && (e => eligibleSince({
        mode: 'chat', userId: e.userId, conversationId: e.conversationId,
        projectId: e.projectId, text: e.text, requestedAt: e.observedAt,
      })),
      onCommit: config.getOptionalBoolean('proactiveIntelligence.enabled')
        ? userId => container.get<MemoryChangeListener>(CoreTypes.MemoryChangeListener).changed(userId)
        : undefined,
      onRequest: (lag) => {
        metrics.incrementCounter('memory_consolidation_requests_total', 1);
        metrics.recordHistogram('memory_consolidation_queue_lag_ms', lag);
      },
      useStoredEmbeddings:
        config.getOptionalString('conversationRecall.search.semantic.mode') !== 'disabled' &&
        config.getOptionalString('memory.search.semantic.mode') !== 'disabled',
      dailyLimit: config.getOptionalNumber('memory.consolidation.dailyLimit'),
      onProposal: (proposed, accepted) => {
        metrics.incrementCounter('memory_consolidation_proposed_total', proposed);
        metrics.incrementCounter('memory_consolidation_validated_total', accepted);
        log.debug('Memory proposal counts', { proposed, accepted });
      },
      onFailure: (e) =>
        log.warn('Memory extraction failed', {
          name: e instanceof Error ? e.name : 'Unknown',
          code:
            typeof e === 'object' && e && 'code' in e && /^[a-z_]{1,50}$/.test(String(e.code))
              ? String(e.code)
              : undefined,
        }),
      shadow: config.getOptionalBoolean('memory.consolidation.shadow') ?? false,
    },
  );
  const metrics = container.get<
    import('../../../core/domain/ports/metrics/MetricsService.js').MetricsService
  >(CoreTypes.MetricsService);
  const stop = new AbortController();
  let active: Promise<void> | undefined;
  const poll = () => {
    active ??= service
      .runCycle(stop.signal)
      .then((result) => {
        if (result.processed || result.failed) {
          log.info('Memory consolidation cycle', result);
          metrics.incrementCounter('memory_consolidation_processed_total', result.processed);
          metrics.incrementCounter('memory_consolidation_failed_total', result.failed);
        }
      })
      .catch(() => {
        if (!stop.signal.aborted) log.warn('Memory consolidation failed');
      })
      .finally(() => {
        active = undefined;
      });
  };
  let wakeTimer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = subscribeMemoryWork(container.get<Knex>(CoreTypes.KnexClient), () => {
    if (!wakeTimer) {
      wakeTimer = setTimeout(() => {
        wakeTimer = undefined;
        if (!stop.signal.aborted) poll();
      }, 250);
      wakeTimer.unref();
    }
  });
  const interval = setInterval(
    poll,
    Math.max(1000, config.getOptionalNumber('memory.consolidation.pollIntervalMs') ?? 30000),
  );
  interval.unref();
  poll();
  return {
    async stop() {
      unsubscribe();
      if (wakeTimer) clearTimeout(wakeTimer);
      clearInterval(interval);
      stop.abort();
      await active;
    },
  };
}
