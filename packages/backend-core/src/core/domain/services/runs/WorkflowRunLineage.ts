import type { Run } from '../../models/runs/Run.js';
import type { RunRepository } from '../../ports/repositories/runs/RunRepository.js';

export async function requiresWorkflowRestoreHold(run: Run, runs: Pick<RunRepository, 'getById'>): Promise<boolean> {
  if (run.origin === 'workflow') return true;
  if (!run.rootRunId || run.rootRunId === run.id) return false;
  const root = await runs.getById(run.rootRunId);
  return !root || root.userId !== run.userId || root.origin === 'workflow';
}
