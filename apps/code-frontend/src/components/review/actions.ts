import type { CodeSession } from '@gaia-framework/code-preview-client';

type Publication = Pick<CodeSession, 'commitRevision' | 'commitSha' | 'destination' | 'github' | 'pushed' | 'mergedSha'>;

export function nextReviewAction(
  session: Publication,
  revision: string,
  hasChanges: boolean,
  verified: boolean,
) {
  if (!verified || session.mergedSha) return 'rerun';
  if (session.commitRevision !== revision) return hasChanges ? 'commit' : 'rerun';
  if (!session.github && session.destination && session.commitSha && session.pushed !== session.commitSha) {
    return 'push';
  }
  return 'rerun';
}

export type ReviewAction = ReturnType<typeof nextReviewAction> | 'comment' | 'restore';

export function checkAction(hasResults: boolean) {
  return hasResults ? 'Rerun checks' : 'Run checks';
}
