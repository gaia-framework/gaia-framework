import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Run directly after building action-executor-core and local-agent. All writes stay in a disposable repository.
import { execFileSync } from 'node:child_process';

import assert from 'node:assert/strict';

import { createHmac, randomUUID, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, mkdir, writeFile, rm, realpath, access, stat, utimes } from 'node:fs/promises';
import { configureCode, git, settings } from '../../../../../local-agent/dist/code/Grant.js';
import { codeActions } from '../../../../../local-agent/dist/code/Action.js';

const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-code-test-')));
try {
  const source = join(root, 'project'),
    dest = join(root, 'trees'),
    config = join(root, 'grants.json');
  await mkdir(source);
  await mkdir(dest);
  const file = join(source, 'readme.md');
  await git(source, ['init', '-q', '-b', 'develop']);
  await writeFile(file, 'original\n');
  await writeFile(join(source, '.gitignore'), 'ignored.md\n');
  await git(source, ['add', 'readme.md', '.gitignore']);
  const blob = (data: string | Buffer) =>
    execFileSync(hostExecutable('git', root), ['hash-object', '-w', '--stdin'], { cwd: source, input: data, windowsHide: true })
      .toString()
      .trim();
  const text = blob('fixture\n'),
    big = blob(randomBytes(32 * 1024 * 1024));
  const total = process.argv.includes('--huge') ? 100010 : 20010;
  const lines = Array.from(
    { length: total },
    (_, i) => '100644 ' + text + '\tfiles/' + Math.floor(i / 250) + '/v' + i + '.txt\n',
  );
  lines.push('100644 ' + big + '\tasset.bin\n');
  await git(source, ['update-index', '--index-info'], undefined, lines.join(''));
  await git(source, ['commit', '-qm', 'init']);
  await writeFile(file, 'dirty\n');
  await writeFile(join(source, 'unsaved.md'), 'private');
  const grant = {
    repository: source,
    worktrees: dest,
    branch: 'develop',
    check: 'test -s files/80/v20009.txt && test "$(wc -c <asset.bin)" = 33554432',
    image:
      'ghcr.io/gaia-framework/gaia-workspace-executor@sha256:caa352f0660c69a9b4e63e58847b32b5bf3b0356c3291c972a5286416f617db4',
  };
  await assert.rejects(configureCode(config, 'example', { ...grant, worktrees: source }));
  const revision = await configureCode(config, 'example', grant);
  await assert.rejects(configureCode(config, 'example', grant));
  const secret = await readFile((await settings(config)).grants.example.keyFile);
  const core = codeActions(config, { read: true, write: true, shell: true });
  const action = 'local_agent_code_workspace';
  assert.deepEqual(core.listActions(), [action]);
  const task = { owner: 'qa', id: randomUUID(), branch: 'develop' };
  function sign(op: string, args: unknown[] = [], expires = Date.now() + 30000) {
    const body = JSON.stringify({
      handle: 'example',
      revision,
      op,
      args,
      task,
      nonce: randomUUID(),
      expires,
    });
    return { body, mac: createHmac('sha256', secret).update(body).digest('hex') };
  }
  async function run(payload: ReturnType<typeof sign>, allowedRoots = [source, dest]) {
    let answer: { accepted: boolean; result: unknown } | undefined;
    await core.handleMessage(
      { id: randomUUID(), action, payload },
      {
        env: { rootDir: source, allowedRoots },
        sendResp: (r) => {
          const body = r.payload;
          assert.ok(body && typeof body === 'object' && 'accepted' in body);
          answer = { accepted: body.accepted === true, result: 'result' in body ? body.result : undefined };
        },
      },
    );
    assert.ok(answer, "No response from the local agent");
    return answer;
  }

  type Results = {
    clone: object;
    entries: { files: string[]; next?: string; stale?: boolean };
    edit: unknown;
    file: { revision: string; content: string };
    tree: string;
    check: { status: string };
  };

  async function probe<Op extends keyof Results>(op: Op, args: unknown[] = []) {
    const start = performance.now();
    const out = await run(sign(op, args));
    console.log(op, Math.round(performance.now() - start), 'ms', out.accepted);
    assert.equal(out.accepted, true);
    return out.result as Results[Op];
  }
  Object.assign(task, await probe('clone'));
  const page = await probe('entries', [{ limit: 250, session: task.id, q: 'V20009' }]);
  assert.deepEqual(page.files, ['files/80/v20009.txt']);
  const first = await probe('entries', [{ limit: 250, session: task.id, q: '' }]);
  assert.equal(first.files.length, 250);
  assert.ok(first.next);
  const second = await probe('entries', [{ limit: 250, session: task.id, q: '', cursor: first.next }]);
  assert.equal(new Set([...first.files, ...second.files]).size, 500);
  const finalFile = 'files/' + Math.floor((total - 1) / 250) + '/v' + (total - 1) + '.txt';
  assert.equal((await probe('file', [finalFile])).content, 'fixture\n');
  const checkout = join(dest, task.id);
  await writeFile(join(checkout, 'ignored.md'), 'ignored');
  for (const op of ['file', 'edit'])
    assert.equal((await run(sign(op, ['ignored.md', 'changed', 'new', false]))).accepted, false);
  await probe('edit', ['extra.md', 'test', 'new', false]);
  assert.equal(
    (await probe('entries', [{ limit: 250, session: task.id, q: '', cursor: first.next }])).stale,
    true,
  );
  const extra = await probe('file', ['extra.md']);
  await probe('edit', ['extra.md', '', extra.revision, true]);
  const f = await probe('file', ['readme.md']);
  await probe('edit', ['readme.md', 'revised\n', f.revision, false]);
  const tree = await probe('tree');
  const far = join(checkout, finalFile);
  const initial = await stat(far);
  await writeFile(far, 'changed\n');
  await utimes(far, initial.atime, initial.mtime);
  const modified = await probe('tree');
  assert.notEqual(modified, tree);
  const independent = join(root, 'reference.index');
  await git(checkout, ['read-tree', 'HEAD'], independent);
  execFileSync(
    hostExecutable('git', root),
    ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', 'add', '--all', '--', '.'],
    {
      cwd: checkout,
      windowsHide: true,
      timeout: 180000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_INDEX_FILE: independent,
      },
    },
  );
  assert.equal((await git(checkout, ['write-tree'], independent)).trim(), modified);
  assert.equal((await git(checkout, ['diff', '--cached', '--name-only'])).trim(), '');
  console.log(
    'Same-length edit with restored timestamp detected, tree matches git add --all, staging unchanged',
  );
  await writeFile(far, 'fixture\n');
  await utimes(far, initial.atime, initial.mtime);
  assert.equal(await probe('tree'), tree);
  const pending = probe('check', [tree]);
  const browse = async () => {
    const lock = config + '.example.lock';
    for (let i = 0; i < 100; i++) {
      if (
        await access(lock).then(
          () => true,
          () => false,
        )
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await access(lock);
    assert.equal((await probe('file', [finalFile])).content, 'fixture\n');
    await access(lock);
    console.log('Read completed while the signed check held the worktree lock');
  };
  const [result] = await Promise.all([pending, browse()]);
  assert.equal(result.status, 'passed');
  assert.equal(await readFile(file, 'utf8'), 'dirty\n');
  assert.equal(await readFile(join(source, 'unsaved.md'), 'utf8'), 'private');
  console.log('Verified signed local worktree and retained original edits');
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
