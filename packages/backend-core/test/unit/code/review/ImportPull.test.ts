import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import type { Grant, Task } from '../../../../src/modules/code/domain/Session.js';
import type { GitHubApi } from '../../../../src/modules/code/infrastructure/repository/GithubPullRequest.js';
import { importPull } from '../../../../src/modules/code/infrastructure/repository/ImportPull.js';

const repository = 'example/calendar';
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const oldTree = 'c'.repeat(40);
const newTree = 'd'.repeat(40);
const grant: Grant = {
  id: 'demo', name: 'Calendar', branch: 'main', test: '', users: ['alice'],
  github: { repository, account: true, access: 'read' },
};
const task: Task = {
  id: 'sample', owner: 'alice', version: 1, state: 'running', updatedAt: '', branch: 'gaia/sample',
  targetId: 'demo', title: 'Import', repository: 'Calendar', host: 'managed', model: 'test',
  policy: 'test', message: 'running', comments: [], checkpoints: [], history: [], base,
};

function fixture() {
  const replies = new Map<string, Record<string, unknown>>();
  function blob(path: string, value: string | Buffer) {
    const bytes = Buffer.from(value);
    const size = bytes.length;
    const sha = hash('sha1', Buffer.concat([Buffer.from('blob ' + size + '\0'), bytes]), 'hex');
    replies.set('/git/blobs/' + sha, { sha, size, encoding: 'base64', content: bytes.toString('base64') + '\n' });
    return { mode: '100644', type: 'blob', sha, path, size };
  }
  const before = [blob('calendar.ts', 'old\n'), blob('obsolete.txt', 'removed')];
  const after = [blob('calendar.ts', 'updated ✓\n'), blob('new.txt', '')];
  const pull = {
    number: 42, state: 'open', merged: false, changed_files: 3,
    base: { sha: base, ref: 'main', repo: { full_name: repository } },
    head: { sha: head, ref: 'fix/calendar', repo: { full_name: repository } },
  };
  const comparison = {
    status: 'ahead', merge_base_commit: { sha: base },
    files: [
      { filename: 'calendar.ts', sha: after[0].sha, status: 'modified' },
      { filename: 'obsolete.txt', sha: before[1].sha, status: 'removed' },
      { filename: 'new.txt', sha: after[1].sha, status: 'added' },
    ],
  };
  const current = { sha: newTree, tree: after, truncated: false };
  replies.set('/pulls/42', pull);
  replies.set('/compare/' + base + '...' + head + '?per_page=1', comparison);
  replies.set('/git/commits/' + base, { sha: base, tree: { sha: oldTree } });
  replies.set('/git/commits/' + head, { sha: head, tree: { sha: newTree } });
  replies.set('/git/trees/' + oldTree + '?recursive=1', { sha: oldTree, tree: before, truncated: false });
  replies.set('/git/trees/' + newTree + '?recursive=1', current);
  const reads: string[] = [];
  const api: GitHubApi = async (path, body, method) => {
    assert.equal(method, undefined);
    assert.equal(body, undefined);
    reads.push(path);
    const reply = replies.get(path);
    assert.ok(reply, 'Unexpected GitHub API path');
    return structuredClone(reply);
  };
  return { before, after, current, pull, comparison, reads, api, blob, replies };
}

describe('Import a same-repository GitHub pull request as reviewed text', () => {
  it('returns pinned revisions on either host and never writes to GitHub', async () => {
    const { api, before, reads } = fixture();
    const preview = await importPull(api, task, grant, 42, '');
    assert.deepEqual(preview, { head, files: [
      { path: 'calendar.ts', content: 'updated ✓\n', remove: false, revision: before[0].sha },
      { path: 'obsolete.txt', content: '', remove: true, revision: before[1].sha },
      { path: 'new.txt', content: '', remove: false, revision: 'new' },
    ] });
    const local = { ...grant, local: { deviceId: 'mac', handle: 'calendar', revision: 'r1', label: 'Studio' } };
    assert.deepEqual(await importPull(api, { ...task, host: 'local' }, local, 42, head), preview);
    assert.equal(reads.filter(path => path === '/pulls/42').length, 4);
  });

  it('rejects invalid arguments and grants before a request', async () => {
    const { api, reads } = fixture();
    await assert.rejects(importPull(api, task, grant, 1.5, ''));
    await assert.rejects(importPull(api, task, grant, 42, 'branch'));
    await assert.rejects(importPull(api, { ...task, base: undefined }, grant, 42, head));
    await assert.rejects(importPull(api, { ...task, owner: 'eve' }, grant, 42, head));
    await assert.rejects(importPull(api, task, { ...grant, id: 'elsewhere' }, 42, head));
    await assert.rejects(importPull(api, task, { ...grant, github: undefined }, 42, head));
    assert.equal(reads.length, 0);
  });

  it('refuses stale heads and rechecks the PR after fetching its blobs', async () => {
    const { api, pull, reads } = fixture();
    await assert.rejects(importPull(api, task, grant, 42, base), /changed since preview/);
    assert.deepEqual(reads, ['/pulls/42']);
    const moving: GitHubApi = async path => {
      if (path.startsWith('/git/blobs/')) pull.head.sha = 'f'.repeat(40);
      return api(path);
    };
    await assert.rejects(importPull(moving, task, grant, 42, head), /changed during/);
  });

  const invalid: [string, (data: ReturnType<typeof fixture>) => void][] = [
    ['a fork', ({ pull }) => { pull.head.repo.full_name = 'another/calendar'; }],
    ['a base in another repository', ({ pull }) => { pull.base.repo.full_name = 'other/calendar'; }],
    ['a different base revision', ({ pull }) => { pull.base.sha = head; }],
    ['a different starting branch', ({ pull }) => { pull.base.ref = 'develop'; }],
    ['a closed pull request', ({ pull }) => { pull.state = 'closed'; }],
    ['a stale merge base', ({ comparison }) => { comparison.merge_base_commit.sha = head; }],
    ['an invalid object ID', ({ after }) => { after[1].sha = '../main'; }],
    ['an abbreviated tree', ({ current }) => { current.truncated = true; }],
    ['a hidden change', ({ after, blob }) => { after.push(blob('extra', 'unknown')); }],
    ['a rename', ({ comparison }) => { comparison.files[0].status = 'renamed'; }],
    ['a repeated filename', ({ comparison }) => { comparison.files[1] = comparison.files[0]; }],
    ['a symlink', ({ after }) => { after[1].mode = '120000'; }],
    ['a submodule', ({ before }) => { before[1].type = 'commit'; }],
    ['a mode change', ({ after }) => { after[0].mode = '100755'; }],
    ['an unexpected blob', ({ after, replies }) => { replies.get('/git/blobs/' + after[0].sha)!.content = 'AAAAAAAAAAAAAAA='; }],
    ['too many files', ({ pull }) => { pull.changed_files = 31; }],
    ['an oversized deleted file', ({ before }) => { before[1].size = 128 * 1024 + 1; }],
  ];

  for (const [name, mutate] of invalid) {
    it('rejects ' + name, async () => {
      const source = fixture();
      mutate(source);
      await assert.rejects(importPull(source.api, task, grant, 42, head), { name: 'Error' });
    });
  }

  it('checks the combined size before downloading any content', async () => {
    const { pull, after, comparison, blob, api, reads } = fixture();
    const data = 'X'.repeat(128 * 1024);
    for (let i = 0; i < 8; i++) {
      const item = blob('part-' + i, data);
      after.push(item);
      comparison.files.push({ filename: item.path, sha: item.sha, status: 'added' });
      pull.changed_files++;
    }
    await assert.rejects(importPull(api, task, grant, 42, head), /1 MiB/);
    assert.equal(reads.some(path => path.startsWith('/git/blobs/')), false);
  });

  it('refuses binary and invalid UTF-8 in both old and new data', async () => {
    for (const data of [Buffer.from([0]), Buffer.from([255])]) {
      const { api, blob, after, before, comparison } = fixture();
      before[1] = blob('obsolete.txt', data);
      comparison.files[1].sha = before[1].sha;
      await assert.rejects(importPull(api, task, grant, 42, head), /UTF-8/);
      after[0] = blob('calendar.ts', data);
      comparison.files[0].sha = after[0].sha;
      await assert.rejects(importPull(api, task, grant, 42, head), /UTF-8/);
    }
  });

  it('does not import unsafe paths or repository automation', async () => {
    for (const path of ['../escape', '.env', '.git/config', '.gitmodules', '.gitattributes',
      '.github/workflows/test.yml', 'con.txt', 'src\\other', 'GIT~1/config']) {
      const { api, after, comparison } = fixture();
      after[1].path = path;
      comparison.files[2].filename = path;
      await assert.rejects(importPull(api, task, grant, 42, head), /Unsupported import path/);
    }
  });
});
