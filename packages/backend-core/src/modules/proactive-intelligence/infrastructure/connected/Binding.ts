import { createHash } from 'node:crypto';
import type { ConsumerEvidence, Publication, Tracker, Proof } from '../../domain/continuity/Tracking.js';
import type { Account } from '../../application/Ports.js';
import type { Candidate, Scope, Source } from '../../domain/Insight.js';
import { sameDestination } from '../../domain/Insight.js';

export interface ReadContext {
  account: Account;
  scope: Scope;
  now: number;
  base: Candidate[];
  failed?: (source: string, error: unknown) => void;
  permitted?: (source: string) => boolean;
}

export interface Binding {
  repository?: string;
  repositoryId?: string;
  verify?(step: Tracker, signal: AbortSignal, owner?: Account): Promise<Proof>;
  consumers?(targets: Publication[], signal: AbortSignal): Promise<ConsumerEvidence[]>;
  source: Source;
  read(context: ReadContext, signal: AbortSignal): Promise<Candidate[]>;
  appointments?(context: ReadContext, signal: AbortSignal): Promise<{
    source: string;
    key: string;
    title: string;
    startsAt: string;
  }[]>;
  /** Optional interruption signal for this exact grant. Never creates inbox evidence. */
  calendarWindow?(
    context: ReadContext,
    signal: AbortSignal,
    until: number,
  ): Promise<import('../../domain/reliability/WorkCalendar.js').Interval[]>;
  busy?(context: ReadContext, signal: AbortSignal): Promise<boolean>;
}

export interface Connector {
  bindings(
    userId: string,
    signal: AbortSignal,
    grants?: readonly string[],
    failed?: ReadContext['failed'],
  ): Promise<Binding[]>;
}

export function key(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
}

export function commitments({ account, base, scope }: ReadContext) {
  return base.filter(
    (candidate) =>
      candidate.kind === 'commitment' &&
      sameDestination(candidate, scope) &&
      candidate.evidence.every(
        (e) =>
          account.settings.sources.includes(e.source) &&
          Date.parse(e.observedAt) >= consentSince(account, e.source),
      ) &&
      candidate.evidence.some((e) => e.source === 'memory' || e.source === 'learned'),
  );
}

export function consentSince(account: Account, source: string) {
  return Math.max(account.since, account.grantedAt?.[source] ?? 0);
}

// A failed provider can suppress its own observations only. Stop following continuation
// tokens on timeout even when the provider's gateway cannot cancel an in-flight request.
export async function isolated<T>(
  operation: (signal: AbortSignal) => Promise<T[]>,
  failed?: (error: unknown) => void,
  signal = AbortSignal.timeout(10_000),
): Promise<T[]> {
  try {
    signal.throwIfAborted();
    return await Promise.race([
      operation(signal),
      new Promise<T[]>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
    ]);
  } catch (error) {
    failed?.(error);
    return [];
  }
}

export async function collectBounded<T, U>(
  values: T[],
  read: (value: T) => Promise<U[]>,
  signal: AbortSignal,
  failed?: (error: unknown, value: T) => void,
): Promise<U[]> {
  const results: U[] = [];
  for (let start = 0; start < values.length; start += 3) {
    signal.throwIfAborted();
    const group = await Promise.allSettled(values.slice(start, start + 3).map((value) => read(value)));
    for (const [index, entry] of group.entries()) {
      if (entry.status === 'fulfilled') results.push(...entry.value);
      else failed?.(entry.reason, values[start + index]);
    }
  }
  return results;
}
