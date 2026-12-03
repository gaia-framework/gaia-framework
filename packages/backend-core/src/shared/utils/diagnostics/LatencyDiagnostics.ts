import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/** Technical context never authorizes work. No prompt, audio or tool payloads. */
export interface LatencyContext {
  connectionId?: string;
  sessionId?: string;
  epoch?: number;
  generation?: number;
  delegationId?: string;
  evidenceId?: string;
  contextRevision?: number;
  taskId?: string;
  taskRevision?: number;
  runId?: string;
  conversationId?: string;
  operationId?: string;
  toolCallId?: string;
  commandId?: string;
  model?: string;
  transport?: string;
  profile?: string;
  spanId?: string;
}

type Fields = LatencyContext & Record<string, string | number | boolean | undefined>;

export type LatencyLogger = { info(message: string, fields: object): void };

type Logger = LatencyLogger;

type Outcome = 'completed' | 'failed' | 'cancelled' | 'observed';

type TraceStore = LatencyContext & { queries?: { count: number } };

const context = new AsyncLocalStorage<TraceStore>();

/** Called by the infrastructure query event; never receives SQL or bindings. */
export function observeLatencyQuery(): void {
  const counter = context.getStore()?.queries;

  if (counter)
    counter.count++;
}

const identifierKeys = new Set([
  'connectionId',
  'sessionId',
  'delegationId',
  'evidenceId',
  'taskId',
  'runId',
  'conversationId',
  'operationId',
  'toolCallId',
  'commandId',
  'model',
  'transport',
  'profile',
  'spanId',
  'entryId',
  'clipId',
  'status',
  'parentSpanId',
  'responseId',
  'requestId',
  'outcome',
  'scope',
  'reason',
  'phase',
  'clock'
]);

const hashKeys = new Set([
  'toolNamesHash',
  'toolSchemaHash',
  'expectedRoomHash',
  'actualRoomHash',
  'expectedMicrophoneIdentityHash',
  'microphoneTrackHash',
  'expectedLocalParticipantIdentityHash',
  'actualLocalParticipantIdentityHash',
]);

/** Allowlist excludes free text, bodies and error messages, including at runtime. */
export function latencyFields(fields: Fields): Fields {
  const result: Fields = {};

  for (const [key, value] of Object.entries(fields)) {
    if (typeof value === 'number' && Number.isFinite(value))
      result[key] = value;
    else if (typeof value === 'boolean')
      result[key] = value;
    else if (typeof value === 'string' && hashKeys.has(key)
      && /^[a-f0-9]{64}$/.test(value))
      result[key] = value;
    else if (key === 'toolChoice' && typeof value === 'string'
      && ['unspecified', 'auto', 'none', 'required', 'function', 'custom', 'allowed_tools', 'other'].includes(value))
      result[key] = value;
    else if (typeof value === 'string' && identifierKeys.has(key))
      result[key] = value.slice(0, 160);
  }

  return result;
}

/** Bounded, deferred logging follows the existing stream recorder's failure isolation. */
export class LatencyRecorder {
  private pending: Array<{ logger: Logger; fields: Fields }> = [];
  private dropped = 0;
  private scheduledAt = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly limit = 1024) {}

  observe(logger: Logger, stage: string, fields: Fields): void {
    if (this.pending.length >= this.limit) {
      this.dropped++;

      return;
    }

    this.pending.push({
      logger,
      fields: {
        ...latencyFields(fields),
        stage,
        observedAt: Date.now(),
        monotonicMs: performance.now(),
        processId: process.pid,
        clock: 'process_monotonic',
        processTimeOrigin: performance.timeOrigin,
        buildId: process.env.GAIA_ACCEPTANCE_BUILD_ID
      }
    });

    if (!this.timer) {
      this.scheduledAt = performance.now();
      this.timer = setTimeout(() => this.flush(), 1000);
    }

    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer)
      clearTimeout(this.timer);

    this.timer = undefined;
    const deferredFlushLagMs = Math.max(0, performance.now() - this.scheduledAt - 1000);
    const entries = this.pending;
    this.pending = [];
    const droppedObservations = this.dropped;
    this.dropped = 0;

    for (const [index, { logger, fields }] of entries.entries()) {
      try {
        logger.info('Latency observation', { ...fields, ...(index === 0 ? { droppedObservations, deferredFlushLagMs } : {}) });
      }
      catch { /* Diagnostics cannot fail an application operation. */ }
    }
  }
}

const recorder = new LatencyRecorder();

export const flushLatencyDiagnostics = (): void => recorder.flush();

export const latencyEnabled = (): boolean => process.env.GAIA_LATENCY_DIAGNOSTICS === 'true';

export function observeLatency(logger: Logger | undefined, stage: string, fields: Fields = {}): void {
  if (!logger || !latencyEnabled())
    return;

  const { queries: _queries, ...parent } = context.getStore() ?? {};
  recorder.observe(logger, stage, {
    ...parent,
    spanId: undefined,
    parentSpanId: parent?.spanId,
    phase: 'event',
    ...fields
  });
}

export function startLatencySpan(logger: Logger | undefined, stage: string, fields: Fields = {}) {
  const enabled = !!logger && latencyEnabled();
  const started = performance.now();
  const { queries: _queries, ...parent } = context.getStore() ?? {};
  const spanId = enabled ? randomUUID() : undefined;
  const attributes = {
    ...parent,
    ...fields,
    parentSpanId: parent?.spanId,
    spanId
  };
  const queries = { count: 0 };
  let ended = false;

  const mark = (phase: string, extra: Fields = {}) => {
    if (enabled)
      observeLatency(logger, stage, {
        ...attributes,
        ...extra,
        phase,
        elapsedMs: performance.now() - started
      });
  };

  mark('started');

  return {
    mark,
    run: <T>(work: () => T): T => enabled ? context.run({
      ...parent,
      ...fields,
      spanId,
      queries
    }, work) : work(),
    end: (outcome: Outcome = 'completed', extra: Fields = {}) => {
      if (ended)
        return;

      ended = true;
      mark('finished', { ...extra, outcome, directQueryCount: queries.count });
    },
  };
}

export async function measureLatency<T>(
  logger: Logger | undefined,
  stage: string,
  fields: Fields,
  work: () => T | Promise<T>
): Promise<T> {
  if (!logger || !latencyEnabled())
    return work();

  const span = startLatencySpan(logger, stage, fields);

  try {
    const value = await span.run(work);
    span.end();

    return value;
  }
  catch (error) {
    span.end(error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed');

    throw error;
  }
}

/** Read usage from the response already consumed; absent fields remain absent. */
export function responseUsage(response: unknown): Fields {
  if (!response || typeof response !== 'object')
    return {};

  const value = response as {
    id?: unknown;
    _request_id?: unknown;
    status?: unknown;
    output?: unknown;
    usage?: unknown
  };
  const fields: Fields = typeof value.id === 'string' ? { responseId: value.id } : {};

  if (typeof value._request_id === 'string')
    fields.requestId = value._request_id;
  if (typeof value.status === 'string')
    fields.status = value.status;
  if (Array.isArray(value.output)) {
    fields.outputFunctionCallCount = value.output.filter(item => item && typeof item === 'object' && item.type === 'function_call').length;
    fields.outputToolCallCount = value.output.filter(item => item && typeof item === 'object'
      && typeof item.type === 'string' && item.type.endsWith('_call')).length;
  }
  if (!value.usage || typeof value.usage !== 'object')
    return fields;

  const usage = value.usage as Record<string, unknown>;

  for (const [source, target] of [['input_tokens', 'inputTokens'], ['output_tokens', 'outputTokens'], ['total_tokens', 'totalTokens']]) {
    if (typeof usage[source] === 'number' && Number.isFinite(usage[source]) && usage[source] >= 0)
      fields[target] = usage[source];
  }
  for (const [source, field, target] of [
    ['input_tokens_details', 'cached_tokens', 'cachedTokens'],
    ['output_tokens_details', 'reasoning_tokens', 'reasoningTokens']
  ]) {
    const details = usage[source];

    if (details && typeof details === 'object' && typeof (details as Record<string, unknown>)[field] === 'number'
      && Number.isFinite((details as Record<string, number>)[field]) && (details as Record<string, number>)[field] >= 0)
      fields[target] = (details as Record<string, number>)[field];
  }

  return fields;
}



export async function observeResponse<T>(logger: Logger, fields: Fields, work: () => PromiseLike<T>): Promise<T> {
  if (!latencyEnabled())
    return work();

  const span = startLatencySpan(logger, 'model.request', fields);

  try {
    const result = await span.run(work);
    const usage = responseUsage(result);
    span.end(usage.status === 'incomplete'
      || usage.status === 'failed' ? 'failed' : 'completed', usage);

    return result;
  }
  catch (error) {
    span.end('failed');

    throw error;
  }
}

export async function observeResponseStream<T>(
  logger: Logger,
  fields: Fields,
  work: () => PromiseLike<AsyncIterable<T>>
): Promise<AsyncIterable<T>> {
  if (!latencyEnabled())
    return work();

  const startedAt = performance.now();
  const span = startLatencySpan(logger, 'model.request', fields);
  let upstream: AsyncIterable<T>;

  try {
    upstream = await span.run(work);
    span.mark('stream_available');
  }
  catch (error) {
    span.end('failed');

    throw error;
  }

  const availableAt = performance.now();

  return {
    async *[Symbol.asyncIterator]() {
      const iterationStartedAt = performance.now();
      let upstreamWaitMs = 0;
      let downstreamHoldMs = 0;
      let waitingSince: number | undefined = iterationStartedAt;
      const timing = () => ({
        streamSetupMs: availableAt - startedAt,
        consumerStartDelayMs: iterationStartedAt - availableAt,
        upstreamWaitMs,
        downstreamHoldMs,
        observerMs: Math.max(0, performance.now() - iterationStartedAt - upstreamWaitMs - downstreamHoldMs)
      });
      let first = true;
      let outcome: Outcome = 'cancelled';

      try {
        for await (const event of upstream) {
          upstreamWaitMs += performance.now() - waitingSince!;
          waitingSince = undefined;

          if (first) {
            span.mark('first_event');
            first = false;
          }

          const item = event as { type?: string; response?: unknown };

          if (item.type === 'response.function_call_arguments.done')
            span.mark('tool_arguments_complete');

          if (item.type === 'response.completed' || item.type === 'response.incomplete') {
            span.mark('provider_complete', { ...responseUsage(item.response), ...timing() });
            outcome = item.type === 'response.completed' ? 'completed' : 'failed';
          }

          if (item.type === 'response.failed' || item.type === 'error')
            outcome = 'failed';

          const yieldedAt = performance.now();

          try {
            yield event;
          } finally {
            downstreamHoldMs += performance.now() - yieldedAt;
            waitingSince = performance.now();
          }
        }
      } catch (error) {
        outcome = 'failed';

        throw error;
      }
      finally {
        // Includes the final next()/return() wait, including cancellation cleanup.
        if (waitingSince !== undefined)
          upstreamWaitMs += performance.now() - waitingSince;

        span.end(outcome, timing());
      }
    }
  };
}
