import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextPublication } from '../../../packages/code-preview-client/src/publication/nextPublication.ts';
import { displayBranch } from '../src/components/navigation/navigationRows.ts';
import { checkAction, nextReviewAction } from '../src/components/review/actions.ts';

test('preserves user names and shortens only the generated branch ID', () => {
  assert.equal(displayBranch('feature/week-view'), 'feature/week-view');
  assert.equal(displayBranch('gaia/feature-week-view'), 'gaia/feature-week-view');
  assert.equal(displayBranch('gaia/b6f7a416-9608-430a-91f7-3880e4364484'), 'gaia/b6f7a416');
});

test('offers only authorized steps on the currently verified GitHub commit', () => {
  const row = {
    github: true, githubActions: ['push', 'draft', 'ready'], state: 'review',
    branch: 'feature/test', destination: 'example/test', commitSha: 'abc', commitRevision: 'tree',
    review: { revision: 'tree', checks: [{ status: 'passed' }] },
  };
  assert.equal(nextPublication(row), 'push');
  assert.equal(nextPublication({ ...row, githubActions: [] }), undefined);
  assert.equal(nextPublication({ ...row, commitRevision: 'previous' }), undefined);
  assert.equal(nextPublication({ ...row, review: { revision: 'tree', checks: [] } }), undefined);
  const pushed = { ...row, pushed: 'abc' };
  assert.equal(nextPublication(pushed), 'draft');
  const pr = { ...pushed, pullRequest: 'https://github.com/example/test/pull/1' };
  assert.equal(nextPublication(pr), 'ready');
  const ready = { ...pr, pullRequestReady: true };
  assert.equal(nextPublication(ready), undefined);
  const allowed = { ...ready, githubActions: ['merge'] };
  assert.equal(nextPublication(allowed), 'merge');
  assert.equal(nextPublication({ ...allowed, mergedSha: 'xyz' }), undefined);
});

test('offer checks for unverified revisions, including revisions with an existing commit', () => {
  assert.equal(nextReviewAction({}, 'a', true, false), 'rerun');
  const committed = { commitSha: 'abc', commitRevision: 'a', destination: 'origin' };
  assert.equal(nextReviewAction(committed, 'a', true, false), 'rerun');
  assert.equal(checkAction(false), 'Run checks');
  assert.equal(checkAction(true), 'Rerun checks');
});

test('offer commit only for verified changes that are not already committed', () => {
  assert.equal(nextReviewAction({}, 'b', false, true), 'rerun');
  assert.equal(nextReviewAction({}, 'b', true, true), 'commit');
  assert.equal(nextReviewAction({ commitRevision: 'a' }, 'b', true, true), 'commit');
  assert.equal(nextReviewAction({ commitRevision: 'b' }, 'b', true, true), 'rerun');
});

test('offer push only for the matching unpublished commit on a non-GitHub destination', () => {
  const session = { commitSha: 'abc', commitRevision: 'a', destination: 'origin' };
  assert.equal(nextReviewAction(session, 'a', true, true), 'push');
  assert.equal(nextReviewAction({ ...session, pushed: 'abc' }, 'a', true, true), 'rerun');
  assert.equal(nextReviewAction({ ...session, github: true }, 'a', true, true), 'rerun');
  assert.equal(nextReviewAction({ ...session, destination: undefined }, 'a', true, true), 'rerun');
  assert.equal(nextReviewAction({ ...session, commitSha: undefined }, 'a', true, true), 'rerun');
});
