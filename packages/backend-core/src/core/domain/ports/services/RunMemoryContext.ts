import { createHash } from 'node:crypto';
import type { ContextScope } from '../../models/projects/ContextScope.js';

export interface MemoryCompositionOptions {
  includeLearned: boolean;
  dateQuestionAt?: number;
  conversationId?: string;
  identityQuery?: string;
  voiceStartedAt?: number;
}

export interface RunMemoryContext {
  voiceDateQuestion?(userId: string, conversationId: string, scope: ContextScope): Promise<string>;
  validateIdentityClaims?(runId: string, userId: string, conversationId?: string, scope?: ContextScope): Promise<void>;
  composeInstructions(
    userId: string,
    base?: string | null,
    scope?: ContextScope,
    options?: MemoryCompositionOptions,
  ): Promise<string>;
}

export interface SavedMemoryContextRange {
  dateQuestionAt?: number;
  start: number;
  length: number;
  claims: string[];
  includeLearned: boolean;
  conversationId?: string;
  identityQuery?: string;
}
function contextDigest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function claimDigests(composed: string) {
  return [...composed.matchAll(/<memory>([\s\S]*?)<\/memory>/gu)].map((m) => contextDigest(m[1]));
}

/** Save the original instruction text, and regenerate mutable memory when the Run actually dispatches. */
export function prepareMemoryRange(
  full: string, composed: string, base: string, includeLearned: boolean,
  conversationId?: string, identityQuery?: string, dateQuestionAt?: number,
) {
  const start = full.indexOf(composed);
  if (!composed || composed === base || start < 0) return undefined;
  return {
    instructions: full.slice(0, start) + base + full.slice(start + composed.length),
    range: {
      start, length: base.length, claims: claimDigests(composed), includeLearned,
      ...(conversationId ? { conversationId, identityQuery } : {}),
      ...(dateQuestionAt ? { dateQuestionAt } : {}),
    },
  };
}

export async function restoreMemoryRange(
  port: RunMemoryContext,
  range: SavedMemoryContextRange,
  input: string,
  userId: string,
  scope: ContextScope | undefined,
  continuing: boolean,
) {
  const { start, length } = range;
  if (start < 0 || length < 0 || start + length > input.length)
    throw new Error('Invalid stored memory context');
  const fresh = await port.composeInstructions(userId, input.slice(start, start + length), scope, {
    includeLearned: range.includeLearned,
    ...(range.conversationId ? { conversationId: range.conversationId, identityQuery: range.identityQuery } : {}),
    ...(!continuing && range.dateQuestionAt ? { dateQuestionAt: range.dateQuestionAt } : {}),
  });
  const active = new Set(claimDigests(fresh));
  if (continuing && range.claims.some((hash) => !active.has(hash)))
    throw new Error('Memory changed while this Run was paused. Start a fresh Run to use current memory.');
  return input.slice(0, start) + fresh + input.slice(start + length);
}

/** A live provider already owns its input. Reconnect when a supplied claim becomes ineligible. */
export function liveMemoryCheck(initial: string, read: () => Promise<string>, checkScope?: () => Promise<boolean>) {
  const hashes = claimDigests(initial);
  if (!hashes.length && !checkScope) return undefined;
  return async () => {
    if (checkScope && !await checkScope()) return false;
    if (!hashes.length) return true;
    const active = new Set(claimDigests(await read()));
    return hashes.every((hash) => active.has(hash));
  };
}

export function monitorLiveMemory(check: () => Promise<boolean>, revoked: () => void, intervalMs = 5000) {
  let stopped = false,
    checking = false;
  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };
  const timer = setInterval(async () => {
    if (checking || stopped) return;
    checking = true;
    let valid = false;
    try {
      valid = await check();
    } catch {
      /* Fail closed when ownership or eligibility cannot be checked. */
    }
    checking = false;
    if (!valid && !stopped) {
      stop();
      revoked();
    }
  }, intervalMs);
  timer.unref();
  return stop;
}
