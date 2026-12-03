import assert from 'node:assert/strict';
import type { SubagentScheduling } from '../../../../../src/core/domain/models/subagents/SubagentScheduling.js';

export interface SubagentFixturePolicy {
  scheduling?: SubagentScheduling;
  maxConcurrent?: number;
  maxTotal?: number;
  maxReservedInputTokens?: number;
  maxReservedCostMicroUnits?: number;
  maxTaskDurationMs?: number;
  maxAdmissions?: number;
  modelReservations?: Record<string, {
    tokenPricingCoversAllUsage?: boolean;
    inputTokenCeiling?: number;
    inputMicroUnitsPerMillion?: number;
    outputMicroUnitsPerMillion?: number;
  }>;
}

export function configureSubagentFixturePolicy(policy: SubagentFixturePolicy, environment: Record<string, string>): void {
  const numericKeys = ['maxConcurrent', 'maxTotal', 'maxReservedInputTokens', 'maxReservedCostMicroUnits', 'maxTaskDurationMs', 'maxAdmissions'];

  for (const [key, value] of Object.entries(policy)) {
    assert(numericKeys.includes(key) || key === 'modelReservations' || key === 'scheduling', 'Unknown disposable subagent policy');

    if (key === 'scheduling') {
      assert(value && typeof value === 'object');
      const scheduling = value as SubagentScheduling;

      assert.deepEqual(Object.keys(scheduling).sort((left, right) => left.localeCompare(right)),
        ['maxConcurrent', 'maxConcurrentPerUser', 'userLimits']);
      assert([scheduling.maxConcurrent, scheduling.maxConcurrentPerUser, ...Object.values(scheduling.userLimits)]
        .every(limit => Number.isSafeInteger(limit) && limit >= 1));
    } else if (key === 'modelReservations') {
      validateModelReservations(value);
    } else {
      assert(Number.isSafeInteger(value) && Number(value) >= 0);
    }

    environment[`GAIA_CONFIG_runs_subagents_${key}`] = typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

function validateModelReservations(value: unknown): void {
  assert(typeof value === 'object' && value !== null);

  for (const reservation of Object.values(value)) {
    assert(reservation && typeof reservation === 'object');

    for (const [name, amount] of Object.entries(reservation)) {
      assert(['tokenPricingCoversAllUsage', 'inputTokenCeiling', 'inputMicroUnitsPerMillion', 'outputMicroUnitsPerMillion'].includes(name));

      if (name === 'tokenPricingCoversAllUsage') assert.equal(typeof amount, 'boolean');
      else assert(Number.isSafeInteger(amount) && Number(amount) >= 0);
    }
  }
}
