import type { CodeSummary } from '@gaia-framework/code-preview-client';

const labels = {
  queued: 'Queued', running: 'Running', stopping: 'Stopping', stopped: 'Stopped',
  review: 'Completed', failed: 'Failed', blocked: 'Blocked',
};

export function taskState(row: CodeSummary) {
  if ((row.state === 'running' || row.state === 'review') && row.question) return 'Question';
  if (row.failure?.outcome === 'failed') return 'Check failed';
  if (row.state === 'running' && row.approval) return 'Approval needed';
  return labels[row.state] ?? row.state;
}
