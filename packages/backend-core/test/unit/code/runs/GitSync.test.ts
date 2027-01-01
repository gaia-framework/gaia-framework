import assert from 'node:assert/strict';
import { managedSync } from '../fixtures/ManagedSync.js';

describe('Managed git_sync tool on an isolated task branch', function () {
  this.timeout(60000);
  let fixture: ReturnType<typeof managedSync>;

  beforeEach(async () => {
    fixture = managedSync();
    await fixture.start();
  });

  afterEach(() => fixture?.close());

  async function sync(operation: string, options: Record<string, unknown> = {}) {
    const result = await fixture.tool('git_sync', JSON.stringify({ operation, ...options }));
    return result as { status: string; ready: boolean; source: string; head: string; base: string;
      revision?: string; conflicts: { id: string; paths: string[] }[] };
  }

  it('fetches without moving the branch, then fast-forwards only to the approved source', async () => {
    const { row, host, repo, advance, bare } = fixture;
    const original = row.base;
    assert.equal((await sync('fetch')).status, 'current');
    const earlier = advance('shared.txt', 'first\n');
    const fetched = await sync('fetch', { apply: true });
    assert.equal(fetched.source, earlier);
    assert.equal(fetched.status, 'preview');
    assert.equal(row.base, original);
    assert.equal(bare('rev-parse', row.branch), original);
    const source = advance('shared.txt', 'second\n');
    await assert.rejects(sync('pull', { apply: true, expectedBase: earlier }), /expired/);
    const preview = await sync('pull');
    assert.equal(preview.source, source);
    assert.equal(row.base, original);
    const applied = await sync('pull', { apply: true, expectedBase: source });
    assert.equal(applied.status, 'applied');
    assert.equal(applied.base, source);
    assert.equal(applied.head, source);
    assert.equal(applied.revision, await repo.tree());
    assert.equal((await repo.file('shared.txt')).content, 'second\n');
    assert.equal(bare('rev-parse', 'feature/calendar'), source);
    assert.equal(bare('rev-parse', 'refs/gaia/pre-rebase/' + original), original);
    assert.equal(row.base, source);
    assert.equal(row.commitSha, undefined);
    assert.equal(row.commitRevision, undefined);
    assert.equal(host.read(row.owner, row.id).base, source);
  });

  for (const operation of ['merge', 'rebase']) {
    it('previews and applies ' + operation + ' while preserving the expected parent history', async () => {
      const { row, repo, advance, bare, taskCommit, upstream } = fixture;
      const head = await taskCommit('task.txt', 'mine\n');
      const before = await repo.tree();
      const source = advance('upstream.txt', 'theirs\n');
      await assert.rejects(sync('pull'), /fast-forward/);
      const preview = await sync(operation);
      assert.equal(preview.ready, true);
      assert.equal(preview.source, source);
      assert.equal(await repo.tree(), before);
      assert.equal(bare('rev-parse', row.branch), head);
      const applied = await sync(operation, { apply: true, expectedBase: source });
      assert.equal(applied.status, 'applied');
      assert.equal(applied.base, source);
      assert.equal(applied.head, bare('rev-parse', row.branch));
      assert.equal(applied.revision, await repo.tree());
      assert.equal(row.base, source);
      assert.equal(row.commitRevision, await repo.tree());
      const parents = bare('show', '-s', '--format=%P', row.branch);
      assert.equal(parents, operation === 'merge' ? head + ' ' + source : source);
      assert.equal((await repo.file('task.txt')).content, 'mine\n');
      assert.equal((await repo.file('upstream.txt')).content, 'theirs\n');
      assert.equal(upstream('rev-parse', 'main'), source);
      assert.equal(upstream('status', '--porcelain'), '');
    });
  }

  it('requires a current decision for each merge conflict and keeps the chosen side', async () => {
    const { repo, row, taskCommit, advance, bare } = fixture;
    const file = await repo.file('week.ts');
    const head = await taskCommit(file.path, 'mine\n', file.revision);
    const expectedBase = advance(file.path, 'theirs\n');
    const preview = await sync('merge');
    assert.equal(preview.status, 'conflict');
    assert.deepEqual(preview.conflicts.map(item => item.paths), [['week.ts']]);
    const apply = { apply: true, expectedBase };
    await assert.rejects(sync('merge', apply), /Resolve conflicts/);
    assert.equal(bare('rev-parse', row.branch), head);
    const choices = [{ id: preview.conflicts[0].id, side: 'task' }];
    assert.equal((await sync('merge', { ...apply, choices })).status, 'applied');
    assert.equal((await repo.file(file.path)).content, 'mine\n');
  });

  it('previews successive rebase conflicts without applying earlier decisions to the checkout', async () => {
    const { repo, row, taskCommit, advance, bare } = fixture;
    const file = await repo.file('week.ts');
    await taskCommit(file.path, 'task week\n', file.revision);
    const head = await taskCommit('month.ts', 'task month\n');
    const tree = await repo.tree();
    advance(file.path, 'upstream week\n');
    const expectedBase = advance('month.ts', 'upstream month\n');
    const first = await sync('rebase');
    assert.deepEqual(first.conflicts.map(item => item.paths), [['week.ts']]);
    const choices = [{ id: first.conflicts[0].id, side: 'task' }];
    const second = await sync('rebase', { expectedBase, choices });
    assert.deepEqual(second.conflicts.map(item => item.paths), [['month.ts']]);
    choices.push({ id: second.conflicts[0].id, side: 'target' });
    assert.equal((await sync('rebase', { expectedBase, choices })).ready, true);
    assert.equal(bare('rev-parse', row.branch), head);
    assert.equal(await repo.tree(), tree);
    assert.equal((await sync('rebase', { expectedBase, choices, apply: true })).status, 'applied');
    assert.equal((await repo.file(file.path)).content, 'task week\n');
    assert.equal((await repo.file('month.ts')).content, 'upstream month\n');
  });

  it('rejects rebase decisions without a matching source on preview or apply', async () => {
    const { repo, row, taskCommit, advance, bare } = fixture;
    const file = await repo.file('week.ts');
    const head = await taskCommit(file.path, 'mine\n', file.revision);
    const expectedBase = advance(file.path, 'theirs\n');
    const preview = await sync('rebase');
    const choices = [{ id: preview.conflicts[0].id, side: 'task' }];
    await assert.rejects(sync('rebase', { choices }), /expired/);
    advance(file.path, 'newer\n');
    await assert.rejects(sync('rebase', { expectedBase, choices }), /expired/);
    await assert.rejects(sync('rebase', { expectedBase, choices, apply: true }), /expired/);
    assert.equal(bare('rev-parse', row.branch), head);
    assert.equal((await repo.file(file.path)).content, 'mine\n');
  });

  it('rechecks pairing after preview and stops before writing a revoked checkout', async () => {
    const { access, row, advance, bare } = fixture;
    const expectedBase = advance('upstream.txt', 'new\n');
    let validations = 0;
    access.verify = async () => {
      if (++validations > 1) throw new Error('Revoked');
    };
    await assert.rejects(sync('pull', { apply: true, expectedBase }), /Revoked/);
    assert.equal(bare('rev-parse', row.branch), row.base);
  });

  for (const changed of ['checkout', 'source']) {
    it('preserves a change to the ' + changed + ' during final authorization', async () => {
      const { access, row, advance, bare, repo } = fixture;
      const original = row.base;
      const expectedBase = advance('upstream.txt', 'new\n');
      let validations = 0;
      access.verify = async () => {
        if (++validations !== 2) return;
        if (changed === 'checkout') await repo.edit('mine.txt', 'work in progress\n', 'new');
        else advance('upstream.txt', 'newer\n');
      };
      await assert.rejects(sync('pull', { apply: true, expectedBase }), /Refresh|changed/);
      assert.equal(bare('rev-parse', row.branch), original);
      assert.equal(row.base, original);
      if (changed === 'checkout') assert.equal((await repo.file('mine.txt')).content, 'work in progress\n');
    });
  }

  it('does not synchronize a dirty, published, read-only, side-chat or unpaired workspace', async () => {
    const { row, access, job, repo } = fixture;
    access.paired = false;
    await assert.rejects(sync('fetch'), /paired/);
    access.paired = true;
    job.side = true;
    await assert.rejects(sync('merge'), /direct turn/);
    job.side = false;
    row.accessMode = 'read';
    await assert.rejects(sync('rebase'), /read-only/);
    row.accessMode = 'workspace';
    row.pushed = row.base;
    await assert.rejects(sync('pull'), /unpublished/);
    row.pushed = undefined;
    await repo.edit('new.txt', 'uncommitted\n', 'new');
    await assert.rejects(sync('merge'), /workspace edits/);
    assert.equal((await repo.file('new.txt')).content, 'uncommitted\n');
  });
});
