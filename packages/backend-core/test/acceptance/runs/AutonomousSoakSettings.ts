import assert from 'node:assert/strict';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const MAXIMUM_SOAK_DURATION_MS = 6 * HOUR_MS;

export interface AutonomousSoakSettings {
  readonly smoke: boolean;
  readonly durationMs: number;
  readonly deadlineMs: number;
  readonly modelPacingMs: number;
  readonly minimumRenewals: number;
}

/** Extend observed wall time without increasing the existing paid-generation ceiling. */
export function autonomousSoakSettings(smoke: boolean, durationMinutes?: string, requiredRenewals?: string): AutonomousSoakSettings {
  assert(durationMinutes === undefined || /^\d+$/.test(durationMinutes), 'Use an integer soak duration in minutes');
  const minutes = durationMinutes === undefined ? 90 : Number(durationMinutes);
  assert(Number.isSafeInteger(minutes) && minutes >= 90 && minutes <= MAXIMUM_SOAK_DURATION_MS / MINUTE_MS,
    'Select a soak duration from 90 through 360 minutes');

  if (smoke) {
    assert(requiredRenewals === undefined, 'Smoke rehearsal cannot qualify credential renewal');
    return { smoke, durationMs: 20_000, deadlineMs: 15 * MINUTE_MS, modelPacingMs: 0, minimumRenewals: 0 };
  }

  const durationMs = minutes * MINUTE_MS;
  const defaultRenewals = Math.max(1, Math.floor((durationMs - MINUTE_MS) / HOUR_MS));
  assert(requiredRenewals === undefined || /^\d+$/.test(requiredRenewals), 'Use an integer minimum renewal count');
  const minimumRenewals = requiredRenewals === undefined ? defaultRenewals : Number(requiredRenewals);
  assert(Number.isSafeInteger(minimumRenewals) && minimumRenewals >= defaultRenewals,
    'An explicit renewal requirement must not weaken the profile default');

  return {
    smoke,
    durationMs,
    deadlineMs: durationMs + 30 * MINUTE_MS,
    modelPacingMs: durationMs / 60,
    minimumRenewals,
  };
}

/** Closely repeated renewal calls must not stand in for several one-hour credential lifetimes. */
export function spacedCredentialRenewals(timestamps: readonly number[]): number {
  assert(timestamps.every(time => Number.isSafeInteger(time) && time >= 0), 'Renewal observations require valid timestamps');
  let count = 0;
  let previous = Number.NEGATIVE_INFINITY;

  for (const time of [...timestamps].sort((left, right) => left - right)) {
    if (time - previous < 45 * MINUTE_MS) continue;
    count++;
    previous = time;
  }

  return count;
}
