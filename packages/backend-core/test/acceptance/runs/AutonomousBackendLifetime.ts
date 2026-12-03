import assert from 'node:assert/strict';

const DEFAULT_BACKEND_LIFETIME_MS = 2 * 60 * 60_000;
const MAXIMUM_BACKEND_LIFETIME_MS = 2_147_483_647;

/** Bounds the isolated child watchdog independently of Run and readiness deadlines. */
export function autonomousBackendLifetimeMs(value?: string): number {
  if (value === undefined) return DEFAULT_BACKEND_LIFETIME_MS;

  assert(/^\d+$/.test(value), 'Backend lifetime must be a positive integer number of milliseconds');
  const lifetimeMs = Number(value);
  assert(Number.isSafeInteger(lifetimeMs) && lifetimeMs > 0 && lifetimeMs <= MAXIMUM_BACKEND_LIFETIME_MS,
    'Backend lifetime must fit a positive native timer delay');
  return lifetimeMs;
}
