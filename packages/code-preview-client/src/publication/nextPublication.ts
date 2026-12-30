import type { CodeSession } from '../CodeClient';

export const labels = {
  push: 'Push to GitHub',
  draft: 'Open draft PR',
  ready: 'Mark ready for review',
  merge: 'Merge pull request',
};

export type PublicationAction = keyof typeof labels;

function nextStep(session: CodeSession): PublicationAction {
  if (session.pushed !== session.commitSha) return 'push';
  if (!session.pullRequest) return 'draft';
  if (!session.pullRequestReady) return 'ready';
  return 'merge';
}

export function nextPublication(session: CodeSession) {
  const { review, commitSha, commitRevision } = session;
  if (
    !session.github || !session.destination || !session.branch || session.mergedSha ||
    session.state !== 'review' || !review || review.truncated || !commitSha ||
    commitRevision !== review.revision || !review.checks.length ||
    !review.checks.every((check) => check.status === 'passed')
  ) return;
  const action = nextStep(session);
  if (session.githubActions?.includes(action)) return action;
}
