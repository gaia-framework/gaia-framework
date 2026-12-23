import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchDelivery, remotePreparation } from './ManagedGitRemote.js';

const oid = 'a'.repeat(40);
const contents = { fileId: 'b'.repeat(32), sha256: 'c'.repeat(64), bytes: 100 };
const preparation = {
  action: 'git_fetch', intent: { repoUrl: 'https://github.com/example/repo' },
  remote: 'origin', repositorySha256: 'd'.repeat(64),
};
const trackingRefs = (count: number) => Object.fromEntries(
  Array.from({ length: count }, (_, index) => [`refs/remotes/origin/pr-${index}`, oid]),
);

test('Local Docker retains stale tracking names without allowing them as selected branches', () => {
  const tracking = { ...trackingRefs(256), 'refs/remotes/origin/release/a+b': oid };
  const fetch = { ...preparation, tracking };
  const push = { ...fetch, action: 'git_push', branch: 'main', oid, contents };
  assert.deepEqual(remotePreparation(fetch, true).tracking, tracking);
  assert.deepEqual(remotePreparation(push, true).tracking, tracking);
  const delivery = { preparation: fetch, branch: 'main', oid, contents, fetchedHeads: 256 };
  assert.deepEqual(fetchDelivery(delivery, true).preparation.tracking, tracking);
  assert.throws(() => fetchDelivery({ ...delivery, fetchedHeads: 257 }, true));
  assert.throws(() => fetchDelivery({ ...delivery, branch: 'release/a+b' }, true));
  assert.throws(() => remotePreparation({ ...push, branch: 'release/a+b' }, true));
});

test('retained tracking snapshots keep per-provider limits, remote identity and object IDs', () => {
  const prepare = (tracking: Record<string, string>, local = true) =>
    remotePreparation({ ...preparation, tracking }, local);
  assert.doesNotThrow(() => prepare(trackingRefs(4096)));
  assert.throws(() => prepare(trackingRefs(4097)));
  assert.doesNotThrow(() => prepare(trackingRefs(256), false));
  assert.throws(() => prepare(trackingRefs(257), false));
  assert.throws(() => prepare({ 'refs/remotes/origin/release/a+b': oid }, false));
  assert.throws(() => prepare({ 'refs/remotes/other/main': oid }));
  assert.throws(() => prepare({ 'refs/remotes/origin/main': 'invalid' }));
  assert.throws(() => prepare({ 'refs/remotes/origin/': oid }));
});
