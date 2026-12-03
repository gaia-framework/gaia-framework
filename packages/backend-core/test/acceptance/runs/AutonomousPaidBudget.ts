import assert from 'node:assert/strict';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { AutonomousUsageFormat } from './AutonomousProviderPolicy.ts';

interface PaidBudget {
  requests: number;
  compactions: number;
  inputBytes: number;
  reservedOutputTokens: number;
  inputTokens: number;
  outputTokens: number;
  unaccountedRequests?: number;
  accountedRequests?: number;
  diagnosticCount?: number;
  diagnosticFile?: string;
  limits?: Readonly<AutonomousPaidBudgetLimits>;
}

interface DiagnosticOptions {
  file?: string;
  secrets?: readonly string[];
}

export interface AutonomousPaidBudgetLimits {
  requests: number;
  compactions: number;
  inputBytes: number;
  reservedOutputTokens: number;
}

export const AUTONOMOUS_SOAK_BUDGET_LIMITS: Readonly<AutonomousPaidBudgetLimits> = Object.freeze({
  requests: 100,
  compactions: 4,
  inputBytes: 16_000_000,
  reservedOutputTokens: 442_368,
});

export const AUTONOMOUS_PORTABLE_BUDGET_LIMITS: Readonly<AutonomousPaidBudgetLimits> = Object.freeze({
  requests: 60,
  compactions: 8,
  inputBytes: 12_000_000,
  reservedOutputTokens: 770_048,
});

const DEFAULT_LIMITS: Readonly<AutonomousPaidBudgetLimits> = Object.freeze({
  requests: 60,
  compactions: 20,
  inputBytes: 4_000_000,
  reservedOutputTokens: 262_144,
});

type Diagnostic = Record<string, unknown>;

/** Persist reservations before I/O, including usage uncertainty after a killed child. */
export class AutonomousPaidBudget {
  private work = Promise.resolve();
  private readonly captures = new Set<Promise<void>>();
  private diagnostics = Promise.resolve();

  private readonly file: string;
  private readonly observe: (value: Record<string, unknown>) => void;
  private readonly diagnosticOptions: DiagnosticOptions;
  private readonly limits: Readonly<AutonomousPaidBudgetLimits>;

  constructor(file: string, observe: (value: Record<string, unknown>) => void = () => undefined,
    diagnosticOptions: DiagnosticOptions = {}, limits: Readonly<AutonomousPaidBudgetLimits> = DEFAULT_LIMITS) {
    this.file = file;
    this.observe = observe;
    this.diagnosticOptions = diagnosticOptions;
    assert(Object.values(limits).every(value => Number.isSafeInteger(value) && value > 0), 'Paid-request limits must be positive integers');
    this.limits = { ...limits };
  }

  reserve(body: string, compact: boolean, maxOutputTokens?: number): Promise<void> {
    const reservedOutput = maxOutputTokens ?? (compact ? 8192 : 4096);
    assert(Number.isSafeInteger(reservedOutput) && reservedOutput > 0, 'Output reservations must be positive integers');

    return this.update(budget => {
      const pending = budget.unaccountedRequests ?? budget.requests + budget.compactions;
      budget.limits = { ...this.limits };
      budget[compact ? 'compactions' : 'requests']++;
      budget.inputBytes += Buffer.byteLength(body, 'utf8');
      budget.reservedOutputTokens += reservedOutput;
      budget.unaccountedRequests = pending + 1;
      assert(budget.requests <= this.limits.requests && budget.compactions <= this.limits.compactions
        && budget.inputBytes <= this.limits.inputBytes && budget.reservedOutputTokens <= this.limits.reservedOutputTokens,
      'The persisted paid-request budget is exhausted');
    });
  }

  capture(response: Response, format: AutonomousUsageFormat = 'responses'): void {
    const work = this.recordUsage(response, format).catch(async error => {
      await this.recordDiagnostic({ kind: 'usage_capture_failed', errors: this.errorChain(error) }).catch(() => undefined);
      this.observe({ kind: 'usage-capture-failed' });
    }).finally(() => { this.captures.delete(work); });
    this.captures.add(work);
  }

  captureFailure(stage: string, error: unknown): void {
    const work = this.recordDiagnostic({ kind: 'local_failure', stage, errors: this.errorChain(error) })
      .catch(() => this.observe({ kind: 'diagnostic-capture-failed' }))
      .finally(() => { this.captures.delete(work); });
    this.captures.add(work);
  }

  async observeFailure<T>(stage: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      this.captureFailure(stage, error);
      throw error;
    }
  }

  async *observeStream<T>(stream: AsyncIterable<T>, stage = 'responses.provider_stream'): AsyncGenerator<T> {
    try {
      yield* stream;
    } catch (error) {
      this.captureFailure(stage, error);
      throw error;
    }
  }

  async drain(timeoutMs = 5_000): Promise<void> {
    await Promise.race([
      Promise.allSettled(this.captures),
      delay(timeoutMs, undefined, { ref: false }),
    ]);
    await this.work;
  }

  private update(update: (budget: PaidBudget) => void): Promise<void> {
    const work = this.work.then(async () => {
      const budget: PaidBudget = JSON.parse(await readFile(this.file, 'utf8'));
      update(budget);
      const temporary = `${this.file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(budget));
      await rename(temporary, this.file);
    });
    this.work = work.catch(() => undefined);
    return work;
  }

  private async recordUsage(response: Response, format: AutonomousUsageFormat): Promise<void> {
    const text = await response.text();
    const streaming = response.headers.get('content-type')?.includes('text/event-stream');
    const events = streaming ? parseEvents(text) : [{ data: JSON.parse(text) }];
    await this.captureTerminalErrors(events, response, !!streaming, format);
    const usage = providerUsage(events, !!streaming, format);
    assert(usage, 'Provider response did not include usage');
    assert([usage.input_tokens, usage.output_tokens].every(value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0),
      'Provider usage must contain valid token counts');
    await this.update(budget => {
      budget.inputTokens += usage.input_tokens ?? 0;
      budget.outputTokens += usage.output_tokens ?? 0;
      budget.unaccountedRequests = Math.max(0, (budget.unaccountedRequests ?? budget.requests + budget.compactions) - 1);
      budget.accountedRequests = (budget.accountedRequests ?? 0) + 1;
    });
    this.observe({ kind: 'provider-usage', inputTokens: usage.input_tokens, outputTokens: usage.output_tokens });
  }

  private async captureTerminalErrors(events: StreamEvent[], response: Response, streaming: boolean, format: AutonomousUsageFormat): Promise<void> {
    for (const { event, data } of events) {
      const failure = data.response?.error ?? data.error;
      if (event !== 'error' && data.type !== 'error' && !failure
        && !['response.failed', 'response.incomplete'].includes(data.type ?? '')) continue;
      const details = failure ?? data;
      await this.recordDiagnostic({
        kind: 'provider_terminal_error', event: safeIdentifier(event), type: safeIdentifier(data.type),
        code: safeIdentifier(details?.code), errorType: safeIdentifier(details?.type),
        param: safeIdentifier(details?.param), message: this.privateText(details?.message, 1000),
        reason: safeIdentifier(data.response?.incomplete_details?.reason),
        responseId: safeIdentifier(data.response?.id), requestId: safeIdentifier(response.headers.get('x-request-id')),
      });
    }
    if (streaming && !hasTerminalEvent(events, format)) {
      await this.recordDiagnostic({ kind: 'provider_stream_without_terminal', requestId: safeIdentifier(response.headers.get('x-request-id')) });
    }
  }

  private errorChain(error: unknown): Diagnostic[] {
    const errors: Diagnostic[] = [];
    while (error && typeof error === 'object' && errors.length < 2) {
      const value = error as Error & { code?: unknown; status?: unknown; type?: unknown; requestID?: unknown };
      errors.push({ name: safeIdentifier(value.name), constructor: safeIdentifier(value.constructor?.name),
        code: safeIdentifier(value.code), type: safeIdentifier(value.type), requestId: safeIdentifier(value.requestID),
        status: typeof value.status === 'number' ? value.status : undefined,
        // JSON parsing errors can quote stream bytes; retain frames but never that message.
        message: error instanceof SyntaxError ? 'JSON parsing failed' : this.privateText(value.message, 1000),
        stack: this.privateText(value.stack?.split('\n').filter(line => line.trimStart().startsWith('at ')).join('\n'), 3000) });
      error = value.cause;
    }
    return errors;
  }

  private privateText(value: unknown, limit: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    let redacted = value;
    for (const secret of this.diagnosticOptions.secrets ?? []) {
      if (secret.length >= 8) redacted = redacted.split(secret).join('[redacted]');
    }
    return redacted.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
      .replace(/\bsk-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, limit);
  }

  private recordDiagnostic(diagnostic: Diagnostic): Promise<void> {
    const file = this.diagnosticOptions.file;
    if (!file) return Promise.resolve();
    const work = this.diagnostics.then(async () => {
      const existing = await readFile(file, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '[]';
        throw error;
      });
      const diagnostics: Diagnostic[] = JSON.parse(existing);
      if (diagnostics.length >= 32) return;
      diagnostics.push({ at: new Date().toISOString(), ...diagnostic });
      await mkdir(dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(diagnostics));
      await rename(temporary, file);
      // Messages and stacks stay in the ignored private file, never the public ledger.
      await this.update(budget => { budget.diagnosticCount = diagnostics.length; budget.diagnosticFile = file; });
    });
    this.diagnostics = work.catch(() => { this.observe({ kind: 'diagnostic-capture-failed' }); });
    return this.diagnostics;
  }
}

interface ProviderErrorDetails { code?: unknown; type?: unknown; param?: unknown; message?: unknown }
interface ProviderEvent {
  type?: string;
  error?: ProviderErrorDetails;
  code?: unknown;
  param?: unknown;
  message?: unknown;
  response?: { id?: unknown; error?: ProviderErrorDetails; incomplete_details?: { reason?: unknown }; usage?: ProviderUsage };
  usage?: ProviderUsage;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  candidates?: { finishReason?: string }[];
}
interface ProviderUsage { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }
interface StreamEvent { event?: string; data: ProviderEvent }

function hasTerminalEvent(events: readonly StreamEvent[], format: AutonomousUsageFormat): boolean {
  if (format === 'google') return events.some(({ data }) => data.candidates?.some(candidate => candidate.finishReason));
  if (format === 'anthropic') return events.some(({ data }) => data.type === 'message_stop');

  return events.some(({ data }) => ['response.completed', 'response.incomplete', 'response.failed'].includes(data.type ?? ''));
}

function providerUsage(events: readonly StreamEvent[], streaming: boolean, format: AutonomousUsageFormat): ProviderUsage | undefined {
  if (streaming && !hasTerminalEvent(events, format)) return undefined;
  if (format === 'google') return googleUsage(events);
  if (format === 'anthropic') return anthropicUsage(events);

  const payload = streaming
    ? events.find(({ data }) => ['response.completed', 'response.incomplete', 'response.failed'].includes(data.type ?? ''))?.data.response
    : events[0]?.data;

  return payload?.usage;
}

function googleUsage(events: readonly StreamEvent[]): ProviderUsage | undefined {
  const usage = events.map(({ data }) => data.usageMetadata).reverse().find(value => value !== undefined);
  if (!usage) return undefined;

  return { input_tokens: usage.promptTokenCount, output_tokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) };
}

function anthropicUsage(events: readonly StreamEvent[]): ProviderUsage | undefined {
  let usage: ProviderUsage | undefined;
  for (const { data } of events) {
    const message = data.message as { usage?: ProviderUsage } | undefined;
    if (message?.usage) usage = { ...usage, ...message.usage };
    if (data.usage) usage = { ...usage, ...data.usage };
  }
  if (!usage) return undefined;

  return { input_tokens: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    output_tokens: usage.output_tokens };
}

function parseEvents(text: string): StreamEvent[] {
  return text.split(/\r?\n\r?\n/).flatMap(block => {
    const lines = block.split(/\r?\n/);
    const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return [];
    const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
    return [{ event, data: JSON.parse(data) }];
  });
}

function safeIdentifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,150}$/.test(value) ? value : undefined;
}
