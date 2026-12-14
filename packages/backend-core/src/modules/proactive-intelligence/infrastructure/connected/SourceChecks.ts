import { ZodError } from 'zod';
import { ExternalProviderRejection } from '../../../../shared/integrations/ExternalProviderRejection.js';
import type { Account, SourceDiagnostic } from '../../application/Ports.js';
import { key } from './Binding.js';

type Status = SourceDiagnostic['status'];
type Failure = Exclude<Status, 'ok'>;
type Report = (event: SourceDiagnostic) => void;

/** Provider data must never be copied to a diagnostic, even on an HTTP error. */
export class SourceError extends Error {
  constructor(
    readonly status: Failure,
    readonly delay?: number,
  ) {
    super(status);
  }
}

export function responseError(response: Response, now = Date.now()) {
  const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
  const delay = retryDelay(response.headers.get('retry-after'), now) ?? (reset > now ? reset - now : undefined);
  if (
    response.status === 429 ||
    (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
  )
    return new SourceError('rate_limited', delay);
  if ([401, 403, 404].includes(response.status)) return new SourceError('blocked');
  return new SourceError('unavailable', delay);
}

function retryDelay(header: string | null, now: number) {
  if (!header) return;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(delay) && delay > 0 ? delay : undefined;
}

function rejected(error: ExternalProviderRejection) {
  if (error.statusCode === 429) {
    const seconds = error.retryAfterSeconds;
    return new SourceError('rate_limited', seconds === undefined ? undefined : seconds * 1000);
  }
  if ([401, 403].includes(error.statusCode)) return new SourceError('blocked');
  // Graph rejects an invalid conversation ID with HTTP 400. One bad reference
  // does not justify an outage cooldown for every thread in that mailbox.
  if ([400, 404, 410, 422].includes(error.statusCode)) return new SourceError('incomplete');
  return new SourceError('unavailable');
}

type HttpFailure = { status?: number; statusCode?: number; retryAfterMs?: number };

function failure(error: unknown) {
  if (error instanceof SourceError) return error;
  if (error instanceof ExternalProviderRejection) return rejected(error);
  if (error instanceof ZodError) return new SourceError('incomplete');
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name))
    return new SourceError('timeout');
  return httpFailure(error as HttpFailure | null);
}

function httpFailure(fields: HttpFailure | null) {
  const status = fields?.status ?? fields?.statusCode;
  if (status === 429) return new SourceError('rate_limited', fields?.retryAfterMs);
  if (status === 401 || status === 403) return new SourceError('blocked');
  return new SourceError('unavailable');
}

const defaultDelay: Partial<Record<Failure, number>> = {
  rate_limited: 60_000,
  timeout: 30_000,
  unavailable: 30_000,
};

// A short, bounded local backoff also protects interactive evidence revalidation.
// It contains no observations, account names, tokens or provider error text.
export class Cooldowns {
  private readonly pending = new Map<string, SourceDiagnostic>();

  read(id: string, now: number) {
    const event = this.pending.get(id);
    if (event?.retryAt && event.retryAt > now) return event;
    this.pending.delete(id);
  }

  record(id: string, event: SourceDiagnostic) {
    if (!event.retryAt) return;
    if (this.pending.size >= 2048) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(id, event);
  }
}

export class SourceChecks {
  private readonly checks = new Map<string, SourceDiagnostic>();
  private readonly waiting = new Set<string>();
  private readonly missing = new Map<string, unknown>();

  constructor(
    private readonly owner: Account,
    private readonly now: number,
    private readonly cooldowns: Cooldowns,
  ) {}

  private id(source: string) {
    return key(this.owner.userId, source);
  }

  ready(source: string) {
    const event = this.cooldowns.read(this.id(source), this.now);
    if (!event) return true;
    this.waiting.add(source);
    this.checks.set(source, event);
    return false;
  }

  checked(source: string) {
    if (!this.checks.has(source)) this.checks.set(source, { source, checkedAt: this.now, status: 'ok' });
  }

  failed(source: string, error: unknown) {
    const { status, delay } = failure(error);
    const duration = delay ?? defaultDelay[status];
    const retryAt = duration ? this.now + Math.min(86_400_000, Math.max(1000, duration)) : undefined;
    const previous = this.checks.get(source);
    if (previous?.retryAt && previous.retryAt >= (retryAt ?? 0)) return;
    this.checks.set(source, { source, checkedAt: this.now, status, ...(retryAt ? { retryAt } : {}) });
  }

  // Workspace IDs are opaque. An unlinked or unavailable provider must not
  // override a successful read of a different provider for the same category.
  discoveryFailed(prefix: string, error: unknown) {
    this.missing.set(prefix, error);
  }

  finish(grants: string[], report?: Report) {
    for (const source of grants) {
      if (!this.checks.has(source)) {
        const prefix = [...this.missing.keys()].find((value) => source.startsWith(value));
        this.failed(source, prefix ? this.missing.get(prefix) : new SourceError('blocked'));
      }
      const event = this.checks.get(source)!;
      if (!this.waiting.has(source)) this.cooldowns.record(this.id(source), event);
      report?.({ ...event });
    }
  }
}
