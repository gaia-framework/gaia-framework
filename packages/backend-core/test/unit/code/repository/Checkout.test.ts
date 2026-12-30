import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { command, Repository } from '../../../../src/modules/code/infrastructure/repository/Repository.js';
import { allowedPath } from '../../../../src/modules/code/domain/Session.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Checkout', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('cancels a pending launch without blocking other sessions', async () => {
    const controller = new AbortController();
    const first = command('git', ['--version'], dir);
    if (process.platform !== 'win32') controller.abort();
    const cancelled = command('git', ['--version'], dir, '', controller.signal);
    controller.abort();
    const last = command('git', ['--version'], dir);

    await assert.rejects(cancelled, { name: 'AbortError' });
    const [before, after] = await Promise.all([first, last]);
    assert.match(before.toString(), /^git version/);
    assert.deepEqual(after, before);
  });

  it('restricts paths and credentials', () => {
    for (const path of ['../out', '.git/config', 'a/.env.local', '/file', 'C:\\file', 'x/id_rsa', 'key.pem'])
      assert.equal(allowedPath(path), false);
  });
  it('compares task and target, guarding unresolved, stale and binary resolutions', async () => {
    const source = join(dir, 'merge-source');
    execFileSync('git', ['init', '-q', '-b', 'main', source]);
    const path = 'three versions.txt';
    function publish(content: string) {
      writeFileSync(join(source, path), content);
      const git = (args: string[]) =>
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
            'user.email=code@localhost',
            '-c',
            'commit.gpgSign=false',
            ...args,
          ],
          { cwd: source },
        );
      git(['add', path]);
      git(['commit', '-qm', 'update']);
    }
    publish('base\n');
    const grant = { id: 'demo', name: 'sample', branch: 'main', source, users: ['alice'], test: 'true' };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    await repo.clone();
    await repo.edit(path, 'ours\n', (await repo.file(path)).revision);
    assert.equal((await repo.mergePreview(path)).conflicts, 0);
    publish('incoming\n');
    const preview = await repo.mergePreview(path);
    assert.equal(preview.conflicts, 1);
    assert.equal(preview.theirs, 'incoming\n');
    await assert.rejects(repo.validateResolution(preview.mergeRevision, preview.merged), /markers/);
    await repo.validateResolution(preview.mergeRevision, 'resolved\n');
    publish('binary\0');
    await assert.rejects(repo.validateResolution(preview.mergeRevision, 'resolved\n'), /target branch/);
    await assert.rejects(repo.mergePreview(path), /binary/);
    assert.equal((await repo.file(path)).revision, preview.revision);
  });
  it('reads literal preview paths and only accepts editable text from the managed index', async () => {
    const grant = { id: 'demo', name: 'sample', branch: 'main', users: ['alice'], test: 'true' };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    execFileSync('git', ['init', '--bare', '-q', repo.root]);
    const path = 'docs/[a] guide.md';
    const html = 'docs/例.html';
    await repo.edit('docs/a guide.md', 'other document', 'new');
    await repo.edit(path, '# Guide\r\n', 'new');
    await repo.edit(html, '<h1>Page</h1>', 'new');
    const [entry] = await repo.entries(path);
    assert.equal(entry.path, path);
    assert.equal((await repo.file(path)).content, '# Guide\r\n');
    assert.equal((await repo.file(html)).content, '<h1>Page</h1>');
    await assert.rejects(repo.file(path, AbortSignal.abort()), { name: 'AbortError' });
    await assert.rejects(repo.file('docs'), /File unavailable/);
    await assert.rejects(repo.file('docs/*.md'), /File unavailable/);
    await assert.rejects(repo.file('../guide.md'));
    await repo.edit(path, '# Updated', entry.hash);
    await assert.rejects(repo.edit(path, 'stale', entry.hash), /File changed/);
    assert.equal((await repo.file('docs/a guide.md')).content, 'other document');

    const git = (args: string[], input?: Buffer) =>
      execFileSync('git', args, { cwd: repo.root, input, windowsHide: true }).toString().trim();
    for (const data of [Buffer.from([0, 1]), Buffer.alloc(256 * 1024 + 1, 65)]) {
      const blob = git(['hash-object', '-w', '--stdin'], data);
      git(['update-index', '--add', '--cacheinfo', '100644', blob, 'asset.html']);
      await assert.rejects(repo.file('asset.html'), { status: 422 });
    }
  });

  it('stages just the selected region from the current tree and refuses stale or injected patches', async () => {
    const source = join(dir, 'hunks');
    execFileSync('git', ['init', '-q', '-b', 'main', source]);
    const name = 'two changes.txt';
    const lines = Array.from({ length: 24 }, (_, n) => 'line ' + n).join('\n') + '\n';
    writeFileSync(join(source, name), lines);
    execFileSync('git', ['add', name], { cwd: source });
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=QA',
        '-c',
        'user.email=code@localhost',
        '-c',
        'commit.gpgSign=false',
        'commit',
        '-qm',
        'base',
      ],
      { cwd: source },
    );
    const grant = { id: 'demo', name: 'sample', branch: 'main', source, users: ['alice'], test: 'true' };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    await repo.clone();
    const edit = lines.replace('line 1\n', 'first\n').replace('line 20\n', 'second\n');
    await repo.edit(name, edit, (await repo.file(name)).revision);
    row.review = await repo.review();
    const before = await repo.scoped('unstaged');
    const pick = [before.base, before.revision, before.diff.match(/^@@ -.*? @@/gm)![1]].join(':');
    await assert.rejects(repo.stage(name, false, pick + '\n+anything'));
    await repo.stage(name, false, pick);
    await assert.rejects(repo.stage(name, false, pick));
    const after = await repo.scoped('staged');
    assert.match(after.diff, /^\+second$/m);
    assert.doesNotMatch(after.diff, /^\+first$/m);
    await assert.rejects(repo.commit('not reviewed'), /Partial staging/);
    await repo.stage(
      name,
      true,
      [after.base, after.revision, after.diff.match(/^@@ -.*? @@/m)![0]].join(':'),
    );
    assert.equal((await repo.scoped('staged')).files.length, 0);
    assert.equal((await repo.file(name)).content, edit);
  });
  it('isolates edits, restores evidence, and only pushes the reviewed commit to an approved local bare destination', async () => {
    const source = join(dir, 'source'),
      publish = join(dir, 'remote.git');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
    git(dir, 'init', '-q', '-b', 'main', source);
    git(dir, 'init', '-q', '--bare', publish);
    writeFileSync(join(source, 'readme.md'), 'hello\n');
    git(source, 'add', 'readme.md');
    git(source, '-c', 'user.name=QA', '-c', 'user.email=code@localhost', 'commit', '-qm', 'base');
    writeFileSync(join(source, 'readme.md'), 'uncommitted\n');
    const grant = {
      id: 'demo',
      name: 'sample',
      branch: 'main',
      source,
      publish,
      users: ['alice'],
      test: 'true',
    };
    const repo = new Repository(
      { directory: dir, image: 'none', model: 'test', targets: [grant] },
      grant,
      row,
    );
    await repo.clone();
    const base = await repo.tree();
    row.checkpoints.push(base);
    const file = await repo.file('readme.md');
    assert.equal(file.content, 'hello\n');
    await repo.edit(file.path, 'updated\n', file.revision);
    await assert.rejects(repo.edit(file.path, 'stale', file.revision));
    await repo.edit('docs/new.txt', 'added', 'new');
    row.review = await repo.review();
    assert.equal(row.review.files.length, 2);
    assert.equal((await repo.range(base, row.review.revision)).files.length, 2);
    assert.equal((await repo.range(row.review.revision, base)).files.length, 2);
    await assert.rejects(repo.range(base, base));
    await assert.rejects(repo.range(base, 'HEAD'));
    const preview = await repo.previewRestore(base);
    assert.equal(preview.files.length, 2);
    assert.equal(await repo.tree(), row.review.revision);
    await assert.rejects(repo.previewRestore('unavailable'));
    assert.equal((await repo.scoped('unstaged')).files.length, 2);
    await repo.stage('docs/new.txt', false);
    assert.equal((await repo.scoped('staged')).files[0].path, 'docs/new.txt');
    assert.equal((await repo.scoped('unstaged')).files[0].path, 'readme.md');
    await assert.rejects(repo.commit('refuse partial staging'), /Partial staging/);
    await repo.stage('docs/new.txt', true);
    assert.equal((await repo.scoped('staged')).files.length, 0);
    await assert.rejects(repo.scoped('last'));
    assert.equal(await repo.tree(), row.review.revision);
    await repo.verifyRetainedReview();
    await repo.commit('reviewed');
    assert.equal(row.commitRevision, row.review.revision);
    await repo.restore(base);
    await assert.rejects(repo.verifyRetainedReview());
    await assert.rejects(repo.push());
    assert.equal((await repo.review()).files.length, 0);
    row.checkpoints.push(row.review.revision);
    await repo.restore(row.review.revision);
    // A third party creates our target ref after review. Even a fast-forward must fail.
    const ref = 'refs/heads/' + row.branch;
    git(source, 'push', publish, 'HEAD:' + ref);
    const unexpected = git(publish, 'rev-parse', ref);
    await assert.rejects(repo.push());
    assert.equal(git(publish, 'rev-parse', ref), unexpected);
    assert.equal(row.pushed, undefined);
    git(publish, 'update-ref', '-d', ref, unexpected);
    await repo.push();
    assert.equal(git(publish, 'rev-parse', 'refs/heads/' + row.branch), row.commitSha);
    assert.equal(git(source, 'status', '--porcelain'), 'M readme.md');
    await repo.edit('docs/new.txt', '', (await repo.file('docs/new.txt')).revision, true);
    assert.equal((await repo.review()).files.length, 1);
  });
});
