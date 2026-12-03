import type { ConfigService } from '@gaia-framework/config';
import type { SubagentLimits } from '../../../domain/models/subagents/Subagent.js';

export function resolveSubagentWorkerLimits(config: ConfigService, userId: string): Pick<SubagentLimits, 'maxConcurrent' | 'maxTotal'> {
  const overrides = config.getOptional<Record<string, { maxConcurrent?: number; maxTotal?: number }>>(
    'runs.subagents.userLimits',
  );
  const user = overrides && Object.hasOwn(overrides, userId) ? overrides[userId] : undefined;

  return {
    maxConcurrent: concurrentWorkerLimit(config, user?.maxConcurrent),
    maxTotal: activeWorkerLimit(config, user?.maxTotal),
  };
}

function concurrentWorkerLimit(config: ConfigService, userValue?: number): number {
  const ceiling = config.getOptional<number>('runs.subagents.maxConcurrent') ?? 3;
  const requested = userValue ?? ceiling;

  if (![ceiling, requested].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 32)) {
    throw new Error('Invalid subagent limit: maxConcurrent');
  }

  return Math.min(ceiling, requested);
}

function activeWorkerLimit(config: ConfigService, userValue?: number): number | null {
  const configured = config.getOptional<number | null>('runs.subagents.maxTotal');
  const ceiling = configured === undefined ? 8 : configured;
  const requested = userValue ?? ceiling;

  if (requested == null) return null;

  if (!Number.isSafeInteger(requested) || requested < 1) throw new Error('Invalid subagent limit: maxTotal');

  return ceiling == null ? requested : Math.min(ceiling, requested);
}
