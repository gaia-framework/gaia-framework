import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Repository } from '../../../../src/modules/code/infrastructure/repository/Repository.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Rebase', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('replays all unpublished task commits and keeps deliberate binary and rename decisions', async () => {
    const source = join(dir, 'source');
    mkdirSync(source);
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'core.autocrlf=false',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'user.name=QA',
          '-c',
          'user.email=qa@localhost',
          '-c',
          'commit.gpgSign=false',
          ...args,
        ],
        { cwd: source },
      );
    git('init', '-b', 'main');
    // Each side renames a different file. The other side edits it under its original name.
    const upstreamRename = 'renamed upstream\n'.repeat(15);
    const taskRename = 'renamed by the task\n'.repeat(15);
    writeFileSync(join(source, 'upstream-old.txt'), upstreamRename + 'base\n');
    writeFileSync(join(source, 'task-old.txt'), taskRename + 'base\n');
    writeFileSync(join(source, 'before.txt'), 'unchanged\n');
    writeFileSync(join(source, 'value.bin'), 'initial\0data');
    git('add', '.');
    git('commit', '-qm', 'initial');
    const grant = { id: 'demo', name: 'demo', branch: 'main', source, users: ['alice'], test: 'true' };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    await repo.clone();
    const bare = (...args: string[]) => execFileSync('git', args, { cwd: repo.root });
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo.root,
      input: 'task\0bytes',
    })
      .toString()
      .trim();
    bare('update-index', '--add', '--cacheinfo', '100644,' + blob + ',value.bin');
    await repo.edit(
      'upstream-old.txt',
      upstreamRename + 'task\n',
      (await repo.file('upstream-old.txt')).revision,
    );
    await repo.edit('task-new.txt', taskRename + 'task\n', 'new');
    await repo.edit('task-old.txt', '', (await repo.file('task-old.txt')).revision, true);
    await repo.edit('task.txt', 'unchanged\n', 'new');
    await repo.edit('before.txt', '', (await repo.file('before.txt')).revision, true);
    row.state = 'review';
    row.review = await repo.review();
    await repo.commit('First');
    await repo.edit('second.txt', 'follow-up', 'new');
    row.review = await repo.review();
    await repo.commit('Second');
    git('mv', 'upstream-old.txt', 'upstream-new.txt');
    writeFileSync(join(source, 'upstream-new.txt'), upstreamRename + 'upstream\n');
    writeFileSync(join(source, 'task-old.txt'), taskRename + 'upstream\n');
    git('mv', 'before.txt', 'target.txt');
    writeFileSync(join(source, 'value.bin'), 'other\0data');
    git('add', '.');
    git('commit', '-qm', 'upstream');
    const preview = await repo.rebase();
    assert.equal(preview.commits, 2);
    assert.equal(preview.ready, false);
    assert.deepEqual(preview.conflicts.map((c) => c.kind).sort(), ['binary', 'rename', 'text', 'text']);
    const input = {
      ...preview,
      version: row.version,
      revision: row.review.revision,
      choices: preview.conflicts.map((c) => ({
        id: c.id,
        side: c.kind === 'binary' || c.paths.includes('upstream-new.txt') ? 'task' : 'target',
      })),
    };
    await assert.rejects(repo.rebase({ ...input, target: input.head }), /expired/);
    await assert.rejects(
      repo.rebase({ ...input, choices: [] }, async () => {}),
      /Resolve/,
    );
    assert.ok((await repo.rebase(input)).ready);
    assert.equal(await repo.tree(), input.revision);
    await repo.rebase(input, async () => {});
    assert.equal(row.base, preview.target);
    assert.equal((await repo.file('upstream-new.txt')).content, upstreamRename + 'task\n');
    assert.equal((await repo.file('task-new.txt')).content, taskRename + 'upstream\n');
    await assert.rejects(repo.file('upstream-old.txt'));
    await assert.rejects(repo.file('task-old.txt'));
    assert.equal((await repo.file('target.txt')).content, 'unchanged\n');
    await assert.rejects(repo.file('task.txt'));
    assert.equal(bare('show', row.commitSha + ':value.bin').toString(), 'task\0bytes');
    assert.equal((await repo.file('second.txt')).content, 'follow-up');
    const retained = bare('rev-parse', 'refs/gaia/pre-rebase/' + preview.head)
      .toString()
      .trim();
    assert.equal(retained, preview.head);

    row.review = await repo.review();
    await assert.rejects(repo.rebase(input), /expired/);
    const current = await repo.rebase();
    assert.equal(current.base, current.target);
    assert.equal(current.head, row.commitSha);
    assert.equal(current.commits, 2);
    assert.deepEqual(current.conflicts, []);
    assert.equal(current.ready, true);
  });
});
