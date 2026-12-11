import type { ConfigService } from '@gaia-framework/config';
import { IdentityMetrics } from '../../../core/application/services/identity/IdentityMetrics.js';
import type { Knex } from 'knex';
import { IdentityReflection } from '../../../core/application/services/identity/IdentityReflection.js';
import type { LLMProviderRegistry } from '../../../core/domain/ports/ai/llm/LLMProviderRegistry.js';
import type { MetricsService } from '../../../core/domain/ports/metrics/MetricsService.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import { IdentityReflectionProvider } from '../../../core/infrastructure/ai/memory/IdentityReflectionProvider.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { writableSources } from '../../../core/infrastructure/persistence/repositories/identity/AdaptiveSources.js';
import { KnexReflectionQueue } from '../../../core/infrastructure/persistence/repositories/identity/KnexReflectionQueue.js';
import { subscribeMemoryWork } from '../../../core/infrastructure/persistence/repositories/memory/MemoryWorkNotification.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';

export function startIdentityReflectionHost(mode: 'inline' | 'dedicated-worker') {
  const container = getActiveContainer();
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  const model = config.getOptionalString('adaptiveIdentity.model');
  if (
    !config.getOptionalBoolean('adaptiveIdentity.enabled') ||
    config.getOptionalBoolean('conversationRecall.enabled') === false ||
    !model ||
    (config.getOptionalString('adaptiveIdentity.hostMode') ?? 'inline') !== mode
  )
    return null;
  const db = container.get<Knex>(CoreTypes.KnexClient);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const metrics = container.get<MetricsService>(CoreTypes.MetricsService);
  const provider = new IdentityReflectionProvider(
    container.get<LLMProviderRegistry>(CoreTypes.LLMProviderRegistry),
    model,
    new IdentityMetrics(metrics),
  );
  const worker = new IdentityReflection(
    new KnexReflectionQueue(db, config.getOptionalBoolean('conversationRecall.userDefaultEnabled') ?? true),
    (task, signal) => provider.propose(task, signal),
    Date.now,
    (counts) => {
      const tags = { shadow: String(counts.shadow) };
      metrics.incrementCounter('adaptive_identity_reflection_processed_total', 1, tags);
      metrics.incrementCounter('adaptive_identity_reflection_proposed_total', counts.proposed, tags);
      metrics.incrementCounter('adaptive_identity_reflection_unsupported_total', counts.unsupported, tags);
      metrics.incrementCounter('adaptive_identity_reflection_accepted_total', counts.accepted, tags);
      logger.debug('Adaptive reflection result', counts);
    },
  );
  // A separate heartbeat continues during slow reflection calls. Replicas share the latest timestamp.
  let beat: Promise<void> | undefined;
  const heartbeat = () => {
    if (beat) return;
    const now = Date.now();
    beat = db('adaptive_worker_health')
      .insert({ hostMode: mode, lastSeenAt: now })
      .onConflict('hostMode')
      .merge(['lastSeenAt'])
      .where('adaptive_worker_health.lastSeenAt', '<', now)
      .then(async () => {
        const pending = await writableSources(
          db,
          config.getOptionalBoolean('conversationRecall.userDefaultEnabled') ?? true,
        )
          .whereNotNull('a.dueAt')
          .min({ oldest: 's.observedAt' })
          .first();
        metrics.setGauge(
          'adaptive_identity_oldest_pending_age_ms',
          pending?.oldest == null ? 0 : Math.max(0, now - Number(pending.oldest)),
        );
      })
      .catch(() => {
        logger.warn('Adaptive identity worker heartbeat failed.');
      })
      .finally(() => {
        beat = undefined;
      });
  };
  heartbeat();
  const heartbeatTimer = setInterval(heartbeat, 10_000);
  heartbeatTimer.unref();
  const abort = new AbortController();
  const dailyLimit = config.getOptionalNumber('adaptiveIdentity.dailyLimit') ?? 100;
  const shadow = config.getOptionalBoolean('adaptiveIdentity.shadow') ?? false;
  let active: Promise<void> | undefined;
  const poll = () => {
    if (abort.signal.aborted || active) return;
    active = (async () => {
      for (let i = 0; i < 8 && !abort.signal.aborted; i++) {
        if ((await worker.cycle(abort.signal, dailyLimit, shadow)) === 'idle') break;
      }
    })()
      .catch(() => {
        if (!abort.signal.aborted) {
          metrics.incrementCounter('adaptive_identity_reflection_failed_total', 1);
          logger.warn('Adaptive identity reflection cycle failed.');
        }
      })
      .finally(() => {
        active = undefined;
      });
  };
  const unsubscribe = subscribeMemoryWork(db, poll);
  const interval = setInterval(
    poll,
    Math.max(1000, config.getOptionalNumber('adaptiveIdentity.pollIntervalMs') ?? 30_000),
  );
  interval.unref();
  poll();
  return {
    async stop() {
      clearInterval(interval);
      clearInterval(heartbeatTimer);
      await beat;
      unsubscribe();
      abort.abort();
      await active;
    },
  };
}
