import assert from 'node:assert/strict';
import sinon from 'sinon';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { managedSync } from '../fixtures/ManagedSync.js';

const repository = 'example/calendar';
const credential = 'GAIA_CODE_GITHUB_CHECKOUT_TEST';

function serveFixture(fixture: ReturnType<typeof managedSync>) {
  const { upstream, advance } = fixture;
  const base = upstream('rev-parse', 'main');
  upstream('switch', '-qc', 'fix/calendar');
  const head = advance('week.ts', 'updated\n');
  upstream('switch', '-q', 'main');
  const replies = new Map<string, unknown>();
  const reads: string[] = [];
  const pull = {
    number: 8, state: 'open', title: 'Calendar update', merged: false, changed_files: 1, draft: true,
    base: { sha: base, ref: 'main', repo: { full_name: repository } },
    head: { sha: head, ref: 'fix/calendar', repo: { full_name: repository } },
  };
  replies.set('/pulls/8', pull);
  replies.set('/pulls?state=open&per_page=50', [pull]);
  replies.set('/issues?state=open&per_page=50', [
    { number: 6, title: 'Missing day' },
    { number: 8, title: 'Calendar update', pull_request: {} },
  ]);
  for (const commit of [base, head]) {
    const tree = upstream('rev-parse', commit + '^{tree}');
    const sha = upstream('rev-parse', commit + ':week.ts');
    const text = Buffer.from(upstream('show', commit + ':week.ts') + '\n');
    const entry = { sha, type: 'blob', mode: '100644', path: 'week.ts', size: text.length };
    replies.set('/git/commits/' + commit, { sha: commit, tree: { sha: tree } });
    replies.set('/git/trees/' + tree + '?recursive=1', { sha: tree, tree: [entry], truncated: false });
    replies.set('/git/blobs/' + sha, { sha, size: text.length, encoding: 'base64', content: text.toString('base64') });
    if (commit === head) {
      replies.set('/compare/' + base + '...' + head + '?per_page=1', {
        status: 'ahead', merge_base_commit: { sha: base }, files: [{ filename: 'week.ts', status: 'modified', sha }],
      });
    }
  }
  const prefix = 'https://api.github.com/repos/' + repository;
  sinon.stub(globalThis, 'fetch').callsFake(async (resource, init) => {
    const url = String(resource);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.ok(url.startsWith(prefix + '/'));
    const path = url.slice(prefix.length);
    reads.push(path);
    assert.ok(replies.has(path), 'Unexpected API path');
    return Response.json(replies.get(path));
  });
  return { pull, reads, head, base };
}

describe('GitHub tools on an isolated managed checkout', function () {
  this.timeout(30000);
  let fixture: ReturnType<typeof managedSync>;
  let service: ReturnType<typeof serveFixture>;
  let previous: string | undefined;

  beforeEach(async () => {
    previous = process.env[credential];
    process.env[credential] = 'fixture';
    fixture = managedSync({ repository, credential, paired: true, access: 'read' });
    await fixture.start();
    service = serveFixture(fixture);
  });

  afterEach(() => {
    sinon.restore();
    if (previous === undefined) delete process.env[credential];
    else process.env[credential] = previous;
    fixture?.close();
  });

  it('lists open PRs and issues separately without exposing GitHub metadata', async () => {
    const { tool, row } = fixture;
    row.accessMode = 'read';
    assert.deepEqual(await tool('github_list', 'pulls'), {
      repository, entries: [{ number: 8, title: 'Calendar update', draft: true }],
    });
    assert.deepEqual(await tool('github_list', 'issues'), {
      repository, entries: [{ number: 6, title: 'Missing day', draft: undefined }],
    });
    await assert.rejects(tool('github_checkout', '', '8'), /read-only/);
    assert.equal(service.reads.length, 2);
  });

  it('previews the exact PR head and applies only reviewable files onto the existing task branch', async () => {
    const { tool, row, repo, bare, upstream } = fixture;
    const { head, base } = service;
    const before = await repo.tree();
    const preview = await tool('github_checkout', '', '8');
    assert.partialDeepStrictEqual(preview, { head, paths: ['week.ts'] });
    assert.equal(await repo.tree(), before);
    await assert.rejects(tool('github_checkout', '', '8', base), /changed since preview/);
    assert.equal(await repo.tree(), before);
    assert.deepEqual(await tool('github_checkout', '', '8', head), {
      status: 'imported', head, applied: ['week.ts'], branch: 'feature/calendar',
    });
    assert.equal((await repo.file('week.ts')).content, 'updated\n');
    assert.equal(await repo.tree(), upstream('rev-parse', head + '^{tree}'));
    assert.equal(bare('rev-parse', row.branch), base);
    assert.equal(upstream('rev-parse', 'main'), base);
    assert.equal(upstream('status', '--porcelain'), '');
    assert.equal(row.commitSha, undefined);
    assert.equal(row.pullRequest, undefined);
    await assert.rejects(tool('github_checkout', '', '8', head), /Workspace has changes/);
  });

  it('does not contact GitHub from a side chat, an unpaired task or a modified workspace', async () => {
    const { access, job, repo, row, tool } = fixture;
    job.side = true;
    await assert.rejects(tool('github_checkout', '', '8'), /direct turn/);
    job.side = false;
    access.paired = false;
    await assert.rejects(tool('github_checkout', '', '8'), /clean paired/);
    access.paired = true;
    await assert.rejects(tool('github_checkout', '', '8/../9'), /clean paired/);
    row.commitSha = row.base;
    await assert.rejects(tool('github_checkout', '', '8'), /clean paired/);
    row.commitSha = undefined;
    await repo.edit('week.ts', 'mine\n', (await repo.file('week.ts')).revision);
    await assert.rejects(tool('github_checkout', '', '8'), /Workspace has changes/);
    assert.equal(service.reads.length, 0);
    assert.equal((await repo.file('week.ts')).content, 'mine\n');
  });

  it('revalidates authorization and detects concurrent edits after loading the PR', async () => {
    const { access, repo, tool } = fixture;
    const { head } = service;
    let calls = 0;
    access.verify = async () => {
      if (++calls === 2) throw new Error('Revoked');
    };
    await assert.rejects(tool('github_checkout', '', '8', head), /Revoked/);
    assert.equal((await repo.file('week.ts')).content, 'original\n');
    access.verify = async () => {
      if (++calls === 4) await repo.edit('mine.txt', 'my work\n', 'new');
    };
    await assert.rejects(tool('github_checkout', '', '8', head), /Workspace changed/);
    assert.equal((await repo.file('mine.txt')).content, 'my work\n');
    assert.equal((await repo.file('week.ts')).content, 'original\n');
  });

  it('does not overwrite a new edit while receiving a file revision', async () => {
    const { repo, tool } = fixture;
    const original = repo.file.bind(repo);
    const read = sinon.stub(repo, 'file').callsFake(async path => {
      await repo.edit(path, 'concurrent edit\n', (await original(path)).revision);
      return original(path);
    });
    await assert.rejects(tool('github_checkout', '', '8', service.head), /changed/);
    assert.ok(read.called);
    assert.equal((await original('week.ts')).content, 'concurrent edit\n');
  });

  it('does not import over an unrelated change during the final pairing check', async () => {
    const { access, repo, tool } = fixture;
    let calls = 0;
    access.verify = async () => {
      if (++calls === 3) await repo.edit('draft.txt', 'my work\n', 'new');
    };
    await assert.rejects(tool('github_checkout', '', '8', service.head), /changed/);
    assert.equal((await repo.file('week.ts')).content, 'original\n');
    assert.equal((await repo.file('draft.txt')).content, 'my work\n');
  });

  it('binds a local file digest to the original Git blob before using it to write', async () => {
    const { host, repo, row, tool } = fixture;
    const grant = host.authorize(row);
    sinon.stub(host, 'authorize').returns({
      ...grant, source: undefined, local: { handle: 'demo', label: 'Desk', deviceId: 'local', revision: '1' },
    });
    const read = repo.file.bind(repo);
    const edit = repo.edit.bind(repo);
    const local = sinon.stub(repo, 'file');
    local.onFirstCall().resolves({ path: 'week.ts', content: 'other', revision: digest('other') });
    local.callsFake(async path => {
      const file = await read(path);
      return { ...file, revision: digest(file.content) };
    });
    const write = sinon.stub(repo, 'edit').callsFake(async (path, content, revision, remove) => {
      const file = await read(path);
      assert.equal(revision, digest(file.content));
      return edit(path, content, file.revision, remove);
    });
    await assert.rejects(tool('github_checkout', '', '8', service.head), /Workspace changed/);
    assert.equal(write.callCount, 0);
    const result = await tool('github_checkout', '', '8', service.head);
    assert.partialDeepStrictEqual(result, { status: 'imported' });
    assert.equal((await read('week.ts')).content, 'updated\n');
  });

  it('discards prior check evidence when a write fails after changing the checkout', async () => {
    const { host, repo, row, tool } = fixture;
    const active = host['jobs'].get(row.id)!;
    active.evidence = { revision: await repo.tree(), check: { name: 'test', output: '', status: 'passed' } };
    const edit = repo.edit.bind(repo);
    sinon.stub(repo, 'edit').callsFake(async (...args) => {
      await edit(...args);
      throw new Error('Connection interrupted');
    });
    const result = await tool('github_checkout', '', '8', service.head);
    assert.partialDeepStrictEqual(result, { status: 'incomplete', stoppedAt: 'week.ts' });
    assert.equal(active.evidence, undefined);
    assert.equal((await repo.file('week.ts')).content, 'updated\n');
  });
});
