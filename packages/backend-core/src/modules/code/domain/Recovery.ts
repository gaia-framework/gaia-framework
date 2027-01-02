import { createHash } from 'node:crypto';
import type { Task, SessionListing } from './Session.js';

export type Failure = {
  id: string;
  phase: 'setup' | 'execution' | 'verification';
  outcome: 'failed' | 'incomplete' | 'unknown' | 'unconfigured' | 'other';
  retryCheck: boolean;
  revision?: string;
};

export type Attention = 'question' | 'approval' | 'blocked' | 'failure' | 'none';

export function failureOf(row: Task): Failure | undefined {
  const verdict = row.state === 'review' && row.review?.checks.some(check => check.status === 'failed');
  if (!verdict && row.state !== 'failed') return;
  const revision = row.review?.revision;
  const fallback = row.base || row.chatOnly ? 'execution' : 'setup';
  const phase = verdict || row.verification ? 'verification' : fallback;
  const outcome = verdict ? 'failed' : row.verification?.outcome ?? 'other';
  // Rename, project moves and cache eviction cannot turn the same incident into a new alert.
  const attempt = row.attempt ?? row.history?.at(-1)?.activity?.id ?? (row.historyStart ?? 0) + (row.history?.length ?? 0);
  const id = createHash('sha256').update(JSON.stringify([row.id, attempt, phase, outcome, row.verification?.revision ?? revision])).digest('hex');
  const retryCheck = !!(outcome === 'incomplete' && revision && row.base && row.checkConfigured &&
    row.verification?.revision === revision && row.accessMode !== 'read' && !row.pendingPublication &&
    !row.queuedPrompt && !row.approval && !row.question);
  return { id, phase, outcome, retryCheck, revision };
}

function reason(row: SessionListing, failure?: Failure): Attention {
  if ((row.state === 'running' || row.state === 'review') && row.question) return 'question';
  if (row.state === 'running' && row.approval) return 'approval';
  if (row.state === 'blocked') return 'blocked';
  return failure ? 'failure' : 'none';
}

export function recoverySummary(row: SessionListing) {
  const task = 'history' in row ? row as Task : undefined;
  const failure = task ? failureOf(task) : row.failure;
  const canContinue = task ? !!(task.chatOnly || task.base) && !task.pendingPublication &&
    ['failed', 'stopped', 'review'].includes(task.state) : row.canContinue;
  return { failure, attentionReason: reason(row, failure), checkConfigured: row.checkConfigured, canContinue };
}
