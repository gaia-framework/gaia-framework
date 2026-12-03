import assert from 'node:assert/strict';

export const RUN_ENDURANCE_DURATION_MS = 31 * 60 * 1000;
export const RUN_QUALIFICATION_DEFAULT_HOLD_MS = 180000;
export const RUN_QUALIFICATION_MAX_HOLD_MS = 40 * 60 * 1000;

export function resolveRunQualificationHoldMs(value = RUN_QUALIFICATION_DEFAULT_HOLD_MS): number {
  assert(Number.isSafeInteger(value) && value >= RUN_QUALIFICATION_DEFAULT_HOLD_MS && value <= RUN_QUALIFICATION_MAX_HOLD_MS,
    'Controlled qualification hold must be an integer between three and forty minutes');

  return value;
}

export function runQualificationHoldEnvironment(options: {
  executionQualification?: boolean; liveProvider?: string; qualificationHoldMs?: number;
}): Record<string, string> {
  if (options.qualificationHoldMs === undefined) return {};

  assert(options.executionQualification === true && !options.liveProvider, 'Extended holds require the isolated scripted unified fixture');

  return { GAIA_UNIFIED_QUALIFICATION_HOLD_MS: String(resolveRunQualificationHoldMs(options.qualificationHoldMs)) };
}
