import { randomUUID } from 'node:crypto';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { terminal, type Assignment } from '../../domain/Assignment.js';
import type { Change, Objective } from './Contract.js';
import { draft } from './Planning.js';
import type { RecordState } from './Repository.js';

export function conflict(): never {
  throw new AppError(409, 'This changed. Refresh Activity and review it again.');
}
export function find<T extends { id: string }>(items: T[], id: string) {
  return items.find((x) => x.id === id) ?? conflict();
}
export function capacity(list: unknown[], max = 50) {
  if (list.length >= max) throw new AppError(400, 'Remove an older entry before adding another.');
}

export function objective(data: RecordState, change: Extract<Change, { action: 'objective' }>, now: number) {
  capacity(data.goals);
  if (change.targetAt && Date.parse(change.targetAt) <= now)
    throw new AppError(400, 'Choose a future target time.');
  if (new Set(change.milestones).size !== change.milestones.length)
    throw new AppError(400, 'Make each milestone distinct.');
  data.goals.unshift({
    id: randomUUID(),
    title: change.title,
    milestones: change.milestones,
    insightGoalId: 'insightGoalId' in change ? change.insightGoalId : undefined,
    completed: 0,
    status: 'active',
    assignmentIds: [],
    targetAt: change.targetAt,
  });
}
export function updateGoal(
  data: RecordState,
  change: Extract<Change, { goalId: string; action: Exclude<Change['action'], 'plan'> }>,
) {
  const goal = find(data.goals, change.goalId);
  if (change.action === 'deleteGoal') data.goals = data.goals.filter((x) => x !== goal);
  else if (change.action === 'pause' && goal.status === 'active') goal.status = 'paused';
  else if (change.action === 'resume' && goal.status === 'paused') goal.status = 'active';
  else if (goal.status === 'active' && ['finish', 'advance'].includes(change.action)) {
    goal.completed = change.action === 'advance' ? goal.completed + 1 : goal.milestones.length;
    if (goal.completed === goal.milestones.length) goal.status = 'completed';
  } else conflict();
  if (data.plan?.goalId === goal.id) delete data.plan;
}

export function segment(goal: Objective, linked: Assignment | undefined, now: number) {
  if (goal.status !== 'active') conflict();
  if (linked && !terminal(linked))
    throw new AppError(409, 'Finish or stop the current assignment before proposing the next one.');
  if (linked?.steps.some((s) => s.authorizedAt && s.status !== 'verified'))
    throw new AppError(409, 'Check the previous action before continuing.');
  const steps = goal.milestones.slice(goal.completed, goal.completed + 16);
  const result = draft(goal.title, steps, false);
  result.goalId = goal.id;
  result.explanation.push(
    'Milestones ' +
      (goal.completed + 1) +
      '–' +
      (goal.completed + steps.length) +
      ' of ' +
      goal.milestones.length +
      '. Confirm progress in the objective after reviewing the outcome.',
  );
  if (goal.targetAt) {
    const days = Math.ceil((Date.parse(goal.targetAt) - now) / 86400000);
    result.explanation.push(
      days <= 0
        ? 'Target time has passed. Reassess the schedule.'
        : days + ' days left. This assignment expires separately.',
    );
  }
  return result;
}
