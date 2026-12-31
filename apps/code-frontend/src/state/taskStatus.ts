import type { CodeSession } from '@gaia-framework/code-preview-client';

type State = CodeSession['state'];

export function isActiveTask(task?: Pick<CodeSession, 'state'>): boolean {
  return task?.state === 'running' || task?.state === 'queued' || task?.state === 'stopping';
}

export const taskLabels: Record<State, string> = {
  queued: 'Queued',
  running: 'Working',
  stopping: 'Stopping…',
  review: 'Completed',
  blocked: 'Needs attention',
  failed: 'Task failed',
  stopped: 'Task stopped',
};

export function taskStateLabel(state: State): string {
  return state === 'review' ? taskLabels.review : state;
}

export function emptyChanges(state: State, hasSnapshot: boolean): string {
  if (hasSnapshot || state === 'review') return 'No changes in this view.';

  switch (state) {
    case 'failed':
      return 'Task failed before a snapshot was available. Check the conversation for details.';
    case 'stopped':
      return 'This task stopped without a review snapshot.';
    case 'blocked':
      return 'This task needs attention. Check the conversation to continue.';
    case 'stopping':
      return 'Stopping the task…';
    default:
      return 'Waiting for a review snapshot…';
  }
}
