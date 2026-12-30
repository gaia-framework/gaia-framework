import { validTaskBranch } from '@gaia-framework/action-executor-core/checkout';
import { requireCode, type Task } from '../../domain/Session.js';

export function taskBranch(task: Pick<Task, 'id' | 'branchName'>, base: string) {
  const name = task.branchName ?? 'gaia/' + task.id;
  requireCode(validTaskBranch(name, base), 'Choose a valid task branch different from the base.', 422);
  return name;
}
