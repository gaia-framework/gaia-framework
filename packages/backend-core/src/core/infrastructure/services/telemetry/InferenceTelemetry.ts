import {
  context, createNoopMeter, metrics, SpanKind, SpanStatusCode, trace,
  type Attributes, type Meter, type MeterProvider, type Span,
} from '@opentelemetry/api';
import { observingRun, recordOperation } from '../../../../shared/utils/diagnostics/RunOperations.js';
import { providerFailure } from './providerFailure.js';
import type { ModelRequestUsage } from '../../../domain/models/runs/ModelRequestUsage.js';

const scope = 'gaia.inference';
const providers = new Set([
  'abliteration', 'alibaba', 'amazon', 'anthropic', 'azure', 'cerebras', 'cloudflare', 'cohere',
  'deepseek', 'empero', 'fireworks', 'foundry-local', 'google', 'groq', 'huggingface', 'lmstudio',
  'meta', 'minimax', 'mistral', 'nvidia', 'ollama', 'ollama-cloud', 'openai', 'opencode',
  'openrouter', 'perplexity', 'requesty', 'togetherai', 'vertex', 'xai',
]);
const providerNames = new Map([
  ['amazon', 'aws.bedrock'], ['google', 'gcp.gen_ai'], ['vertex', 'gcp.vertex_ai'], ['azure', 'azure.ai.inference'],
]);
const modelFamilies = /(?:^|[/.])(?:meta-)?(gpt|claude|gemini|llama|mistral|qwen|grok|gemma|deepseek|minimax|command|muse)(?:[-.\d]|$)/i;
const durationBuckets = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800];

type Operation = 'chat' | 'generate_content';
export type InferenceOutcome = 'completed' | 'cancelled' | 'failed' | 'incomplete';
export interface InferenceResult {
  usage?: ModelRequestUsage;
  outcome?: InferenceOutcome;
  failure?: ReturnType<typeof providerFailure>;
}

// Deployment aliases and model IDs may contain private or user-controlled values.
function dimensions(model: string, operation: Operation) {
  const route = model.split('/', 1)[0];
  const provider = providers.has(route) ? providerNames.get(route) ?? route : 'other';
  const family = modelFamilies.exec(model.slice(model.indexOf('/') + 1, 192))?.[1].toLowerCase() ?? 'other';

  return { 'gen_ai.provider.name': provider, 'gen_ai.operation.name': operation, 'gaia.model.family': family };
}

function createInstruments(meter: Meter) {
  const timing = (name: string, description: string) => meter.createHistogram(name, {
    unit: 's', description, advice: { explicitBucketBoundaries: durationBuckets },
  });
  const tokens = (type: string, description: string) =>
    meter.createCounter('gen_ai.client.inference.usage.' + type, { unit: '{token}', description });

  return {
    duration: timing('gen_ai.client.inference.duration', 'Inference attempt through response consumption or failure'),
    firstChunk: timing('gen_ai.client.inference.time_to_first_chunk', 'Time to first streamed provider event'),
    firstText: timing('gaia.model.time_to_first_text', 'Time to first streamed non-reasoning text delta'),
    failures: meter.createCounter('gaia.model.failures', { description: 'Inference failures by bounded reason' }),
    reports: meter.createCounter('gaia.model.usage_reports', { description: 'Coverage of provider-reported tokens and cost per attempt' }),
    cost: meter.createCounter('gaia.model.reported_cost_microunits', { description: 'Reported cost in micro-units without estimates' }),
    input: tokens('input_tokens', 'Reported input tokens, including cached input'),
    output: tokens('output_tokens', 'Reported output tokens, including reasoning'),
    cached: tokens('cache_read.input_tokens', 'Reported cached subset of input'),
    reasoning: tokens('reasoning.output_tokens', 'Reported reasoning subset of output'),
  };
}

type Instruments = ReturnType<typeof createInstruments>;
let cached: { provider: MeterProvider; instruments?: Instruments } | undefined;

function instruments(): Instruments | undefined {
  const provider = metrics.getMeterProvider();

  if (cached?.provider !== provider) {
    const meter = provider.getMeter(scope);
    cached = { provider, instruments: meter === createNoopMeter() ? undefined : createInstruments(meter) };
  }

  return cached.instruments;
}

function reported(value?: number): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function tokenCoverage(usage: ModelRequestUsage) {
  if (reported(usage.inputTokens) && reported(usage.outputTokens)) return 'complete';
  return [usage.inputTokens, usage.outputTokens, usage.cachedInputTokens, usage.reasoningOutputTokens].some(reported)
    ? 'partial' : 'missing';
}

/** One SDK invocation, or one HTTP hop where the SDK already exposes physical usage. */
export class InferenceTelemetry {
  private readonly at = new Date().toISOString();
  private readonly started = performance.now();
  private ended = false;
  private chunkSeen = false;
  private textSeen = false;
  private readonly span: Span;
  private readonly labels: Attributes;

  constructor(model: string, operation: Operation, stream: boolean, private readonly meter?: Instruments) {
    this.labels = dimensions(model, operation);
    this.span = trace.getTracer(scope).startSpan(operation + ' ' + this.labels['gaia.model.family'], {
      kind: SpanKind.CLIENT,
      attributes: { ...this.labels, 'gen_ai.request.stream': stream },
    });
  }

  run<T>(dispatch: () => T): T {
    return context.with(trace.setSpan(context.active(), this.span), dispatch);
  }

  chunk(visibleText: boolean): void {
    if (this.ended || (this.chunkSeen && (!visibleText || this.textSeen))) return;

    const elapsed = this.elapsed();

    try {
      if (!this.chunkSeen) {
        this.chunkSeen = true;
        this.span.addEvent('gaia.model.first_chunk');
        this.span.setAttribute('gen_ai.response.time_to_first_chunk', elapsed);
        this.meter?.firstChunk.record(elapsed, this.labels);
      }

      if (visibleText && !this.textSeen) {
        this.textSeen = true;
        this.span.addEvent('gaia.model.first_text');
        this.span.setAttribute('gaia.model.time_to_first_text', elapsed);
        this.meter?.firstText.record(elapsed, this.labels);
      }
    } catch { /* Export failures cannot interrupt inference. */ }
  }

  fail(error: unknown, signal?: AbortSignal | null, usage?: ModelRequestUsage): void {
    // Some SDKs turn a deadline into a generic AbortError. The signal retains the cause.
    if (signal?.aborted) {
      const failure = providerFailure(signal.reason);
      if (failure.reason === 'provider_timeout') {
        this.finish({ outcome: 'failed', usage, failure });
      } else {
        this.finish({ outcome: 'cancelled', usage });
      }
      return;
    }

    const cancelled = error instanceof Error &&
      ['AbortError', 'APIUserAbortError', 'OperationCancelledError'].includes(error.name);

    this.finish({ outcome: cancelled ? 'cancelled' : 'failed', usage, failure: cancelled ? undefined : providerFailure(error) });
  }

  finish({ outcome = 'completed', usage = {}, failure }: InferenceResult): void {
    if (this.ended) return;

    this.ended = true;

    try {
      if (outcome === 'failed') failure ??= { reason: 'unknown' };
      const status: Attributes = { 'gaia.outcome': outcome };
      recordOperation({
        kind: 'model', at: this.at, durationMs: Math.round(this.elapsed() * 1000), status: outcome,
        provider: String(this.labels['gen_ai.provider.name']), model: String(this.labels['gaia.model.family']),
        inputTokens: reported(usage.inputTokens) ? usage.inputTokens : undefined,
        outputTokens: reported(usage.outputTokens) ? usage.outputTokens : undefined,
        ...failure,
      });
      if (failure) {
        this.span.setAttribute('gaia.failure.reason', failure.reason);
        if (failure.httpStatus) this.span.setAttribute('http.response.status_code', failure.httpStatus);
        this.meter?.failures.add(1, { ...this.labels, reason: failure.reason });
      }

      if (outcome === 'failed' || outcome === 'incomplete') {
        status['error.type'] = outcome;
        this.span.setStatus({ code: SpanStatusCode.ERROR });
      }

      this.span.setAttributes(status);
      this.meter?.duration.record(this.elapsed(), { ...this.labels, ...status });
      this.recordUsage(usage);
    } catch { /* A telemetry failure never changes provider behavior. */ }
    finally {
      try { this.span.end(); } catch { /* A custom span processor can fail. */ }
    }
  }

  private elapsed(): number {
    return (performance.now() - this.started) / 1000;
  }

  private recordUsage(usage: ModelRequestUsage) {
    const coverage = { 'gaia.token_usage': tokenCoverage(usage), 'gaia.cost_reported': reported(usage.costMicroUnits) };

    this.span.setAttributes(coverage);
    this.meter?.reports.add(1, { ...this.labels, ...coverage });

    for (const [name, value, counter] of [
      ['gen_ai.usage.input_tokens', usage.inputTokens, this.meter?.input],
      ['gen_ai.usage.output_tokens', usage.outputTokens, this.meter?.output],
      ['gen_ai.usage.cache_read.input_tokens', usage.cachedInputTokens, this.meter?.cached],
      ['gen_ai.usage.reasoning.output_tokens', usage.reasoningOutputTokens, this.meter?.reasoning],
      ['gaia.cost_microunits', usage.costMicroUnits, this.meter?.cost],
    ] as const) {
      if (!reported(value)) continue;

      this.span.setAttribute(name, value);
      counter?.add(value, this.labels);
    }
  }
}

export function startInference(model: string, operation: Operation, stream: boolean): InferenceTelemetry | undefined {
  try {
    const meter = instruments();
    if (!meter && !observingRun() && !trace.getActiveSpan()?.isRecording()) return undefined;

    return new InferenceTelemetry(model, operation, stream, meter);
  } catch {
    return undefined;
  }
}

export async function observeInference<T>(
  model: string, dispatch: () => PromiseLike<T>, summarize: (response: T) => InferenceResult,
  signal?: AbortSignal | null, operation: Operation = 'chat',
): Promise<T> {
  const attempt = startInference(model, operation, false);
  if (!attempt) return dispatch();

  try {
    const response = await attempt.run(dispatch);
    try {
      attempt.finish(summarize(response));
    } catch {
      attempt.finish({ outcome: 'incomplete' });
    }

    return response;
  } catch (error) {
    attempt.fail(error, signal);
    throw error;
  }
}
