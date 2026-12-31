import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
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

  it('independently rejects a non-linear export from an older agent before confirmation', async () => {
    const { dir, row, git, merge, base, publisher } = await histories();
    await git('update-ref', 'refs/heads/main', base);
    const bytes = await command('git', ['pack-objects', '--stdout', '--revs'], dir, merge + '\n^' + base + '\n');
    publisher.push = async (_send, _confirm, prepare) => {
      assert.ok(prepare);
      await prepare(pathToFileURL(dir).href, '');
      assert.fail('An imported merge must never reach the confirmation step');
    };
    await assert.rejects(pushGithub(row, publisher, { baseBranch: 'main', pack: bytes.toString('base64') }),
      { status: 409, message: 'Expected linear task history' });
    assert.equal(row.pushed, undefined);
  });
});
