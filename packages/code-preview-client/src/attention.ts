import type { CodeSession, CodeSummary, Organization } from './CodeClient';

type SessionItem = Organization['items'][number];

export function archivedSession(row: Pick<CodeSummary, 'version' | 'state'>, item?: SessionItem) {
  return !!item && item.archivedVersion === row.version && !['queued', 'running', 'stopping'].includes(row.state);
}

export function sessionNeedsAttention(row: CodeSummary, item?: SessionItem) {
  if (archivedSession(row, item)) return false;
  if (row.state === 'running') return !!(row.approval || row.question);
  if (row.state === 'blocked' || (row.state === 'review' && row.question)) return true;
  if (row.state !== 'failed' && row.state !== 'review') return false;
  if (row.failure) return item?.acknowledgedFailureId !== row.failure.id;
  return row.state === 'failed' || (row as CodeSession).review?.checks.some(c => c.status === 'failed') === true;
}

export function passedOnRetry(session: CodeSession) {
  const attempt = session.checkAttempts?.at(-1);
  const review = session.review;
  return session.state === 'review' && !session.failure && !!review && !review.truncated &&
    attempt?.outcome === 'passed' && attempt.id === session.attempt &&
    attempt.revision === review.revision && review.checks.length > 0 &&
    review.checks.every(check => check.status === 'passed');
}

export function latestSessions(rows: CodeSummary[]) {
  const unique = new Map<string, CodeSummary>();
  for (const row of rows) {
    if ((unique.get(row.id)?.version ?? -1) < row.version) unique.set(row.id, row);
  }
  return [...unique.values()];
}
