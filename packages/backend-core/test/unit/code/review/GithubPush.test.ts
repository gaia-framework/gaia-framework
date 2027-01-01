import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { GithubPublication } from '../../../../src/modules/code/infrastructure/repository/GithubPublication.js';
import { pushGithub } from '../../../../src/modules/code/infrastructure/repository/GithubPush.js';
import { command } from '../../../../src/modules/code/infrastructure/repository/RepositoryCommand.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('GitHub publication boundaries', function () {
  this.timeout(30000);
  let fixture: ReturnType<typeof managedSession>;
  beforeEach(() => { fixture = managedSession(); });
  afterEach(() => rm(fixture.dir, { recursive: true, force: true, maxRetries: 3 }));

  async function histories() {
    const { dir, row } = fixture;
    const git = async (...args: string[]) => (await command('git', args, dir)).toString().trim();
    await git('init', '-q', '--bare');
    const tree = await git('mktree');
    const commit = (message: string, ...parents: string[]) =>
      git('commit-tree', tree, '-m', message, ...parents.flatMap(parent => ['-p', parent]));
    const base = await commit('start');
    const left = await commit('left', base);
    const right = await commit('right', base);
    const merge = await commit('merge', left, right);
    const tip = await commit('task', merge);
    row.branch = 'gaia/' + row.id;
    row.base = base;
    row.commitSha = merge;
    row.commitRevision = tree;
    row.review = { base, revision: tree, diff: '', files: [], checks: [], truncated: false };
    const publisher = new GithubPublication({
      id: row.targetId, name: 'Sample', users: [row.owner], test: 'true', branch: 'main',
      github: { account: true, repository: 'example/sample' },
    }, row);
    return { dir, row, git, base, left, right, merge, tip, publisher };
  }

  it('rejects merges and unrelated history before the managed publisher runs', async () => {
    const { dir, row, git, left, right, merge, tip, publisher } = await histories();
    let attempts = 0;
    publisher.push = async () => { attempts++; };
    for (const head of [merge, tip]) {
      row.commitSha = head;
      await assert.rejects(pushGithub(row, publisher, dir), { status: 409, message: 'Expected linear task history' });
    }
    await git('replace', merge, left);
    await assert.rejects(pushGithub(row, publisher, dir), { status: 409 });
    row.base = right;
    row.commitSha = left;
    await assert.rejects(pushGithub(row, publisher, dir), { status: 409 });
    assert.equal(row.pushed, undefined);
    assert.equal(attempts, 0);

    // The same merge is valid when it is the approved base, outside the exported range.
    row.base = merge;
    row.commitSha = tip;
    await pushGithub(row, publisher, dir);
    assert.equal(row.pushed, tip);
    assert.equal(attempts, 1);
  });

  it('stops before contacting the publisher when the local export is canceled', async () => {
    const { row, publisher } = await histories();
    const stop = new AbortController();
    publisher.push = async () => assert.fail('Do not publish a canceled local transfer');
    const receive = async () => stop.abort();
    await assert.rejects(pushGithub(row, publisher, { baseBranch: 'main', receive }, undefined, stop.signal),
      { name: 'AbortError' });
    assert.equal(row.pushed, undefined);
  });

  for (const host of ['managed', 'local']) {
    it('cancels ' + host + ' preflight before accessing the remote', async () => {
      const { dir, row, left, publisher } = await histories();
      const stop = new AbortController();
      row.commitSha = left;
      publisher.push = async (_send, _confirm, prepare) => {
        assert.ok(prepare);
        stop.abort();
        await prepare(pathToFileURL(dir).href, '');
        assert.fail('Canceled preparation continued');
      };
      const source = host === 'managed' ? dir : { baseBranch: 'main', receive: async () => {} };
      await assert.rejects(pushGithub(row, publisher, source, undefined, stop.signal), { name: 'AbortError' });
      assert.equal(row.pushed, undefined);
    });
  }

  it('checks cancellation after confirmation and allows an in-flight push to be verified', async () => {
    const { dir, row, git, left, publisher } = await histories();
    row.commitSha = left;
    const stop = new AbortController();
    const ref = 'refs/heads/' + row.branch;
    const url = pathToFileURL(dir).href;
    publisher.push = async (send, confirm, prepare) => {
      assert.ok(confirm && prepare);
      await prepare(url, '');
      await confirm();
      const sending = send(url, '');
      stop.abort();
      await sending;
      assert.equal(await git('rev-parse', '--verify', ref), left);
    };
    const canceled = new AbortController();
    await assert.rejects(pushGithub(row, publisher, dir, async () => canceled.abort(), canceled.signal),
      { name: 'AbortError' });
    assert.equal(await git('for-each-ref', ref), '');
    assert.equal(row.pushed, undefined);
    await pushGithub(row, publisher, dir, undefined, stop.signal);
    assert.equal(stop.signal.aborted, true);
    assert.equal(row.pushed, left);
  });

  it('independently rejects a non-linear export from a local agent before confirmation', async () => {
    const { dir, row, git, merge, base, publisher } = await histories();
    await git('update-ref', 'refs/heads/main', base);
    const bytes = await command('git', ['pack-objects', '--stdout', '--revs'], dir, merge + '\n^' + base + '\n');
    publisher.push = async (_send, _confirm, prepare) => {
      assert.ok(prepare);
      await prepare(pathToFileURL(dir).href, '');
      assert.fail('An imported merge must never reach the confirmation step');
    };
    const receive = (path: string) => writeFile(path, bytes, { flag: 'wx' });
    await assert.rejects(pushGithub(row, publisher, { baseBranch: 'main', receive }),
      { status: 409, message: 'Expected linear task history' });
    assert.equal(row.pushed, undefined);
  });

  it('verifies a reviewed binary export beyond the legacy limit before publishing', async () => {
    const { dir, row, git, base, publisher } = await histories();
    await git('update-ref', 'refs/heads/main', base);
    const blob = await command('git', ['hash-object', '-w', '--stdin'], dir, randomBytes(5 * 1024 * 1024));
    const record = '100644 blob ' + blob.toString().trim() + '\tdata\n';
    const tree = (await command('git', ['mktree'], dir, record)).toString().trim();
    const head = await git('commit-tree', tree, '-p', base, '-m', 'Review larger file');
    row.commitSha = head;
    row.commitRevision = tree;
    row.review!.revision = tree;
    const bytes = await command('git', ['pack-objects', '--stdout', '--revs'], dir, head + '\n^' + base + '\n');
    assert.ok(bytes.length > 4 * 1024 * 1024);
    let prepared = false;
    publisher.push = async (_send, _confirm, prepare) => {
      assert.ok(prepare);
      await prepare(pathToFileURL(dir).href, '');
      prepared = true;
    };
    const receive = (path: string) => writeFile(path, bytes, { flag: 'wx' });
    await pushGithub(row, publisher, { baseBranch: 'main', receive });
    assert.equal(prepared, true);
    assert.equal(row.pushed, head);
  });
});
