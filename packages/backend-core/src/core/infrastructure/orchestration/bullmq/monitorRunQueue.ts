import type { Queue } from 'bullmq';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import type { RunDispatchClass } from '../../../domain/services/runs/RunSchedulingPolicy.js';

interface TimestampReader {
  hget(key: string, field: string): Promise<string | null>;
}

const states = ['waiting', 'prioritized', 'delayed'] as const;
const intervalMs = 15_000;

/** Never read job bodies or scan a backlog. Priority and due-time order can differ from enqueue order. */
export function monitorRunQueue(
  queue: Pick<Queue, 'getJobCounts' | 'getRanges' | 'toKey' | 'closing'>,
  redis: TimestampReader,
  metrics: MetricsService,
  logger: LoggerService,
  dispatchClass: RunDispatchClass,
  queueName: string,
): () => void {
  if (metrics.isEnabled?.() === false) return () => {};

  const labels = { dispatch_class: dispatchClass, queue_name: queueName };
  let stopped = false;
  let sampling = false;
  let failed = false;

  async function sample() {
    if (queue.closing || stopped) return stop();
    if (sampling) return;

    sampling = true;
    const started = Date.now();

    try {
      const counts = await queue.getJobCounts(...states, 'active');
      const depth = states.reduce((sum, state) => sum + (counts[state] ?? 0), 0);
      const nonempty = states.filter(state => (counts[state] ?? 0) > 0);
      const heads = depth ? await queue.getRanges(nonempty, 0, 0, true) : [];
      if (heads.length !== nonempty.length) return;

      const times = await Promise.all(heads.map(id => redis.hget(queue.toKey(id), 'timestamp')));
      const timestamps = times.map(Number).filter(time => Number.isFinite(time) && time > 0);

      // A vanished head could have been the oldest. Never publish a partial observation as fresh.
      const now = Date.now();
      if (stopped || queue.closing || now - started >= intervalMs || timestamps.length !== heads.length) return;

      const age = Math.max(0, now - Math.min(now, ...timestamps));

      metrics.setGauge('run_queue_depth', depth, labels);
      metrics.setGauge('run_active_count', counts.active ?? 0, labels);
      metrics.setGauge('run_oldest_queued_age_ms', age, labels);
      metrics.setGauge('run_queue_sample_timestamp_seconds', now / 1000, labels);
      failed = false;
    } catch {
      if (!failed && !stopped) logger.warn('Run queue telemetry is stale', labels);
      failed = true;
    } finally {
      sampling = false;
    }
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
  }

  const timer = setInterval(() => void sample(), intervalMs);
  timer.unref();
  void sample();

  return stop;
}
