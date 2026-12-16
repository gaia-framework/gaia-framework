import assert from 'node:assert/strict';
import { resolvedLabel } from '../../domain/ReleaseBindings.js';
import { releaseGate } from '../../domain/ReleaseGate.js';
import { decision } from './recovery/Worker.test.fixture.js';
import { releaseFixture, actions, repo, merged } from './recovery/Release.test.fixture.js';

describe('Verified release outputs', function () {
  this.timeout(30000);
  let f: Awaited<ReturnType<typeof releaseFixture>>;
  beforeEach(async () => {
    f = await releaseFixture();
    f.state.sequence = true;
  });
  afterEach(async () => {
    await f.close();
  });
  const sequence = [
    actions.merge,
    'tag ' + repo + ' v1.2.3 @1',
    'draft-release ' + repo + ' v1.2.3 @1',
    'dispatch ' + repo + ' 34 v1.2.3 @1',
    'publish ' + repo + ' @3 v1.2.3 @1',
    'published ' + repo + ' v1.2.3 @1',
  ];
  const propose = (steps = sequence) =>
    f.app.propose(f.owner, { objective: 'Coordinate private releases', permission: 'release', steps });
  async function execute() {
    const draft = await propose();
    await f.app.change(f.owner, draft.id, decision(draft.revision, 'authorize'));
    for (let i = 0; i < 7; i++) await f.advance();
    return f.app.get(f.owner, draft.id);
  }

  it('binds new tags, drafts and workflow checks to the verified merge after restarts', async () => {
    const row = await execute();
    assert.equal(row.status, 'completed', row.detail);
    assert.equal(row.steps[0].executionId, merged);
    assert.equal(row.steps[2].executionId, '70');
    assert.equal(row.steps[4].executionId, '70');
    assert.equal(row.changesUsed, 5);
    assert.equal(f.state.writes.length, 5);
    assert.equal(f.state.refs.get('refs/tags/v1.2.3'), merged);
    const proof = await f.app.read(f.owner, row.id);
    assert.equal(resolvedLabel(proof.steps, proof.steps[4]), 'publish ' + repo + ' 70 v1.2.3 ' + merged);
    proof.steps[0].status = 'pending';
    assert.throws(() => resolvedLabel(proof.steps, proof.steps[4]));
  });

  it('rejects missing, circular, cross-repository and tag-mismatched references before authorization', async () => {
    for (const line of [
      'tag demo/other v1.2.3 @1',
      'tag ' + repo + ' v1.2.3 @2',
      'after none: build ' + repo + ' @1 Build',
      'after none: provenance ' + repo + ' @demo/app@1.2.3 latest @1',
      'publish ' + repo + ' @2 v1.2.3 @1',
      'draft-release ' + repo + ' v1.2.4 @1',
    ]) {
      await assert.rejects(propose([actions.merge, sequence[1], line]));
    }
    await assert.rejects(propose([actions.branch, actions.merge, 'after 1: build ' + repo + ' @2 Build']));
    await propose([actions.merge, 'after 1: build ' + repo + ' @1 Build']);
    assert.deepEqual(f.state.writes, []);
  });

  it('does not authorize a dispatch with a branch named like the tag', async () => {
    f.state.refs.set('refs/heads/v1.2.3', merged);
    await assert.rejects(propose());
    assert.deepEqual(f.state.writes, []);
  });

  it('recovers only the uniquely marked draft without repeating its creation', async () => {
    f.state.lost = '/releases';
    const row = await execute();
    assert.equal(f.state.writes.filter((path) => path === '/releases').length, 1);
    assert.equal(row.steps[2].executionId, '70', row.detail);
    assert.equal(row.steps[2].status, 'verified');
    assert.equal(f.state.published, false);
  });

  it('validates scoped names, tags and commits separately', () => {
    const name = 'provenance ' + repo + ' @demo/app@1.2.3 ';
    assert.deepEqual(releaseGate(name + 'latest ' + merged), {
      kind: 'provenance',
      repo,
      commit: merged,
      coordinate: '@demo/app@1.2.3',
      distTag: 'latest',
    });
    for (const arg of ['../other ' + merged, 'latest HEAD', 'latest ' + merged + ' extra'])
      assert.throws(() => releaseGate(name + arg));
  });
});
