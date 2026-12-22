import { AsyncLocalStorage } from 'node:async_hooks';
import { context, metrics, SpanStatusCode, trace, type Histogram, type MeterProvider, type Span } from '@opentelemetry/api';
import { recordOperation, startOperation } from './RunOperations.js';

type Medium = 'video' | 'image' | 'music';
type Stage = 'provider' | 'download' | 'save' | 'delivery' | 'notification';
const medium = new AsyncLocalStorage<{ kind: Medium; signal?: AbortSignal }>();
let instrument: { provider: MeterProvider; duration: Histogram } | undefined;

function stageDuration(): Histogram {
  const provider = metrics.getMeterProvider();
  if (instrument?.provider === provider) return instrument.duration;

  const duration = provider.getMeter('gaia.media').createHistogram('gaia.media.stage.duration', {
    unit: 's', advice: { explicitBucketBoundaries: [0.01, 0.05, 0.1, 0.5, 1, 3, 5, 10, 30, 60, 120, 300, 600] },
  });
  instrument = { provider, duration };

  return duration;
}

function failureStatus(signal?: AbortSignal) {
  // Only an explicit caller cancellation suppresses a failure. Deadlines still count.
  try {
    return signal?.aborted && signal.reason?.name !== 'TimeoutError' ? 'cancelled' : 'failed';
  } catch {
    return 'failed';
  }
}

/** Provider and save intervals include any nested downloads. */
export async function mediaStage<T>(kind: Medium, stage: Stage, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const parent = medium.getStore();
  const activeSignal = signal ?? (stage === 'download' && parent?.kind === kind ? parent.signal : undefined);
  const timing = startOperation();
  const labels = { medium: kind, stage };
  let span: Span | undefined;
  let status = 'completed';

  try {
    span = trace.getTracer('gaia.media').startSpan('gaia.media.' + stage, { attributes: labels });
  } catch { /* Diagnostics must not prevent generation. */ }

  try {
    const execute = () => medium.run({ kind, signal: activeSignal }, work);
    return await (span ? context.with(trace.setSpan(context.active(), span), execute) : execute());
  } catch (error) {
    status = failureStatus(activeSignal);
    throw error;
  } finally {
    const elapsed = timing();
    recordOperation({ kind: 'media', name: kind + '_' + stage, status, ...elapsed });
    try {
      span?.setAttribute('gaia.outcome', status);
      if (status === 'failed') span?.setStatus({ code: SpanStatusCode.ERROR });
      span?.end();
    } catch { /* Keep the alert metric independent of tracing. */ }
    try {
      stageDuration().record(elapsed.durationMs / 1000, { ...labels, status });
    } catch { /* Export failures must never cause a second paid request. */ }
  }
}

export function generatedDownload<T>(work: () => Promise<T>): Promise<T> {
  const current = medium.getStore();
  return current ? mediaStage(current.kind, 'download', work) : work();
}
