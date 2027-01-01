import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, mkdir, writeFile, rm, realpath, symlink, utimes } from 'node:fs/promises';
import { configureCode, git, settings } from '../code/Grant.js';
import { codeActions } from '../code/Action.js';
import { Checkout } from '../code/Checkout.js';
import { InterruptedRange } from '../code/GitStream.js';
import { DebugError, DebugSession } from '@gaia-framework/action-executor-core/debug';

test('signed worktree operations isolate the original, honor file revisions and revoke access', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-code-test-')));
  t.after(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const source = join(root, 'project'),
    dest = join(root, 'trees'),
    config = join(root, 'grants.json');
  await mkdir(source);
  await mkdir(dest);
  const file = join(source, 'readme.md');
  await git(source, ['init', '-q', '-b', 'develop']);
  await writeFile(file, 'original\n');
  await writeFile(join(source, '.gitignore'), 'ignored.md\n');
  const special = 'café notes [1].txt';
  await writeFile(join(source, special), 'one\n');
  const lines = Array.from({ length: 24 }, (_, i) => 'row ' + i).join('\n') + '\n';
  await writeFile(join(source, 'multi.txt'), lines);
  await git(source, ['add', 'readme.md', '.gitignore', special, 'multi.txt']);
  await writeFile(join(source, 'sample.py'), 'count = 30\nprint(count)\n');
  await git(source, ['add', 'sample.py']);
  const browser = process.env.GAIA_CODE_TEST_LOCAL_BROWSER === '1';
  if (browser) {
    await writeFile(join(source, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(
      join(source, 'main.ts'),
      [
        'const count: number = 30;',
        'document.body.innerText = String(count);',
        "const field = document.createElement('input');",
        'document.body.appendChild(field);',
        'field.focus();',
        'field.onchange = () => { document.body.innerText = field.value; };',
      ].join('\n'),
    );
    await git(source, ['add', 'index.html', 'main.ts']);
  }
  await git(source, ['commit', '-qm', 'init']);
  await writeFile(file, 'dirty\n');
  await writeFile(join(source, 'unsaved.md'), 'private');
  const debug = browser || process.env.GAIA_CODE_TEST_LOCAL_DEBUG === '1';
  const grant = { repository: source, worktrees: dest, branch: 'develop', debug };
  await assert.rejects(configureCode(config, 'example', { ...grant, worktrees: source }));
  const image = 'test@sha256:' + 'a'.repeat(64);
  const approved = { ...grant, check: 'true', image, githubRepository: 'example/demo' };
  await assert.rejects(configureCode(config, 'bad', { ...approved, check: ' ' }));
  await assert.rejects(configureCode(config, 'bad', { ...approved, githubRepository: 'example/demo.git' }));
  const revision = await configureCode(config, 'example', grant);
  await assert.rejects(configureCode(config, 'example', grant));
  const secret = await readFile((await settings(config)).grants.example.keyFile);
  let core = codeActions(config, { read: true, write: true, shell: false });
  const action = 'local_agent_code_workspace';
  assert.deepEqual(core.listActions(), [action]);
  const task = { owner: 'qa', id: randomUUID(), branch: 'develop' };
  function sign(op: string, args: unknown[] = [], expires = Date.now() + 30000, chunkedReply?: boolean) {
    const body = JSON.stringify({
      handle: 'example',
      revision,
      op,
      args,
      task,
      chunkedReply,
      nonce: randomUUID(),
      expires,
    });
    return { body, mac: createHmac('sha256', secret).update(body).digest('hex') };
  }
  async function run(payload: ReturnType<typeof sign>, allowedRoots = [source, dest]) {
    let answer: any;
    await core.handleMessage(
      { id: randomUUID(), action, payload },
      {
        env: { rootDir: source, allowedRoots },
        sendResp: (r) => {
          answer = r.payload;
        },
      },
    );
    return answer;
  }
  const bad = sign('clone');
  assert.equal((await run({ ...bad, mac: '0'.repeat(64) })).accepted, false);
  assert.equal((await run(sign('clone', [], Date.now() - 1))).accepted, false);
  assert.equal((await run(sign('clone'), [source])).accepted, false);
  // A clean Windows checkout may have CRLF where the committed blob has LF.
  const sample = join(source, 'sample.py');
  const windowsText = 'count = 30\r\nprint(count)\r\n';
  await writeFile(sample, windowsText);
  // Match the index stat information from a CRLF checkout, then touch the file.
  await git(source, ['-c', 'core.autocrlf=true', 'add', '--renormalize', 'sample.py']);
  // Force Git to compare content even on filesystems with coarse timestamp resolution.
  await utimes(sample, 1_700_000_000, 1_700_000_000);
  await git(source, ['config', 'core.autocrlf', 'false']);
  assert.equal((await run(sign('inspect'))).result.changed, 3);
  await git(source, ['config', 'core.autocrlf', 'true']);
  const inspection = (await run(sign('inspect'))).result;
  assert.equal(inspection.changed, 2);
  assert.deepEqual(inspection.paths.sort(), ['readme.md', 'unsaved.md']);
  assert.equal(await readFile(sample, 'utf8'), windowsText);
  await git(source, ['config', '--unset', 'core.autocrlf']);
  await writeFile(sample, windowsText.replaceAll('\r\n', '\n'));
  Object.assign(task, { expectedBase: 'a'.repeat(40) });
  assert.equal((await run(sign('clone'))).accepted, false);
  Object.assign(task, { expectedBase: inspection.base });
  const created = (await run(sign('clone', ['example/demo']))).result;
  assert.equal(created.exportAllowed, undefined);
  Object.assign(task, created);
  const checkout = join(dest, task.id);
  const initial = (await run(sign('tree'))).result;
  assert.equal(initial, (await git(checkout, ['rev-parse', 'HEAD^{tree}'])).trim());
  // A multi-packet response must preserve the original bytes even if an IDE
  // changes the file between requests. Only the first call runs the review.
  await writeFile(join(checkout, 'readme.md'), 'Calendar 📅 résumé 東京\n'.repeat(1000));
  const legacy = (await run(sign('review'))).result;
  assert.ok(Buffer.byteLength(legacy.diff) > 21000);
  const request = sign('review', [], undefined, true);
  const first = await run(request);
  assert.ok(first.chunk.count >= 3 && first.chunk.index === 0);
  assert.equal(Object.hasOwn(first, 'result'), false);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) < 16384);
  assert.deepEqual(await run(request), { accepted: false });
  const { nonce } = JSON.parse(request.body);
  const continuation = (index: number) => sign('readChunk', ['review', nonce, index]);
  await writeFile(join(checkout, 'readme.md'), 'original\n');
  assert.deepEqual(await run(continuation(2)), { accepted: false });
  assert.deepEqual(await run(sign('readChunk', ['file', nonce, 1])), { accepted: false });
  const bytes = [Buffer.from(first.chunk.data, 'base64')];
  for (let index = 1; index < first.chunk.count; index++) {
    const packet = continuation(index);
    const next = await run(packet);
    assert.ok(Buffer.byteLength(JSON.stringify(next)) < 16384);
    assert.equal(next.result.index, index);
    assert.equal(next.result.count, first.chunk.count);
    bytes.push(Buffer.from(next.result.data, 'base64'));
    assert.deepEqual(await run(packet), { accepted: false });
  }
  assert.equal(Buffer.concat(bytes).toString(), JSON.stringify(legacy));
  assert.deepEqual(await run(continuation(1)), { accepted: false });
  const reference = join(root, 'reference-index');
  await writeFile(join(checkout, special), 'two\n');
  await git(checkout, ['add', '--all'], reference);
  const edited = (await run(sign('tree'))).result;
  assert.notEqual(edited, initial);
  assert.equal(edited, (await git(checkout, ['write-tree'], reference)).trim());
  assert.equal((await git(checkout, ['write-tree'])).trim(), initial);
  await writeFile(join(checkout, special), 'one\n');
  const lock = config + '.example.lock';
  await writeFile(lock, '', { flag: 'wx' });
  try {
    const page = { session: task.id, limit: 2, q: 'readme' };
    const packet = sign('entries', [page]);
    const concurrent = await Promise.all([run(packet), run(packet)]);
    assert.equal(concurrent.filter((r) => r.accepted).length, 1);
    assert.deepEqual(concurrent.find((r) => r.accepted).result.files, ['readme.md']);
    assert.equal((await run(sign('file', ['readme.md']))).result.content, 'original\n');
  } finally {
    await rm(lock);
  }
  const interrupted = t.mock.method(Checkout.prototype, 'dispatch', async () => { throw new InterruptedRange(); });
  try {
    assert.deepEqual(await run(sign('syncGithubStream')), { accepted: false, transferInterrupted: true });
    assert.deepEqual(await run(sign('syncGithub')), { accepted: false });
  } finally {
    interrupted.mock.restore();
  }
  assert.deepEqual(await run(sign('syncGithubStream')), { accepted: false });
  const read = sign('file', ['readme.md']);
  const f = (await run(read)).result;
  assert.equal(f.content, 'original\n');
  core = codeActions(config, { read: true, write: true, shell: false });
  assert.equal((await run(read)).accepted, false);
  for (const data of [Buffer.from([0]), Buffer.alloc(256 * 1024 + 1, 'a')]) {
    const path = join(checkout, 'large.md');
    await writeFile(path, data);
    assert.deepEqual(await run(sign('file', ['large.md'])), { accepted: false, fileNotText: true });
    await rm(path);
  }
  for (const name of ['unsaved.md', 'missing/guide.md'])
    assert.deepEqual(await run(sign('file', [name])), { accepted: false, fileUnavailable: true });
  for (const name of ['../project/readme.md', '.git/config', '.env'])
    assert.deepEqual(await run(sign('file', [name])), { accepted: false });
  assert.equal((await run(sign('edit', ['ignored.md', 'not allowed', 'new', false]))).accepted, false);
  await assert.rejects(readFile(join(checkout, 'ignored.md')), { code: 'ENOENT' });
  const create = await run(sign('edit', ['guide.md', 'new file', 'new', false]));
  assert.equal(create.accepted, true);
  const guide = (await run(sign('file', ['guide.md']))).result;
  assert.equal((await run(sign('edit', ['guide.md', '', guide.revision, true]))).accepted, true);
  const edit = () => run(sign('edit', ['readme.md', 'revised\n', f.revision, false]));
  assert.equal((await edit()).accepted, true);
  assert.equal((await edit()).accepted, false);
  const review = (await run(sign('review'))).result;
  assert.equal(review.files[0].path, 'readme.md');
  assert.match(review.diff, /^-original$/m);
  assert.match(review.diff, /^\+revised$/m);
  const readers = await Promise.all(['file', 'file', 'file'].map((op) => run(sign(op, ['readme.md']))));
  assert(readers.every((a) => a.result?.content === 'revised\n'));
  Object.assign(task, { review: review.revision });
  const key = 'a'.repeat(64);
  const debugRequest = (payload: object) => run(sign('debug', [key, payload]));
  assert.equal((await debugRequest({ op: 'open' })).accepted, false);
  if (debug) {
    core = codeActions(config, { read: true, write: true, shell: true });
    const lease = (await debugRequest({ op: 'open' })).result;
    assert.equal(lease.debugOnly, true);
    assert.equal(lease.idleTimeoutSeconds, 1800);
    const id = lease.id;
    try {
      assert.equal((await debugRequest({ op: 'line', id, line: 'echo forbidden' })).accepted, false);
      const start = {
        op: 'debug',
        id,
        sequence: 0,
        action: 'start',
        runtime: 'python',
        path: 'sample.py',
        lines: [2],
      };
      const started = await debugRequest(start);
      assert.equal(started.accepted, true);
      assert.equal((await debugRequest(start)).accepted, false);
      let state;
      for (let i = 0; i < 30; i++) {
        state = (await debugRequest({ op: 'read', id })).result.debug;
        if (state.state === 'paused') break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.equal(state.state, 'paused');
      assert.equal(state.line, 1);
      assert.equal((await debugRequest({ op: 'debug', id, sequence: 1, action: 'continue' })).accepted, true);
      for (let i = 0; i < 30; i++) {
        state = (await debugRequest({ op: 'read', id })).result.debug;
        if (state.line === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.equal(state.line, 2);
      assert.ok(
        state.variables.some((v: { name: string; value: string }) => v.name === 'count' && v.value === '30'),
      );
      if (browser) {
        let sequence = 2;
        const command = async (action: string, options: object = {}) => {
          const response = await debugRequest({ op: 'debug', id, sequence: sequence++, action, ...options });
          assert.equal(response.accepted, true, action);
          return response.result.debug;
        };
        await command('stop');
        await command('start', {
          runtime: 'browser',
          width: 412,
          height: 855,
          path: 'index.html',
          breakpointPath: 'main.ts',
          lines: [2],
        });
        for (let i = 0; i < 230; i++) {
          state = (await debugRequest({ op: 'read', id })).result.debug;
          if (!['starting', 'running'].includes(state.state)) break;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        assert.equal(state.state, 'paused');
        assert.equal(state.frames[0].path, 'main.ts');
        assert.equal(state.frames[0].line, 2);
        assert.match(state.output, /Chromium sandbox verified/);
        await command('continue');
        for (let i = 0; i < 8; i++) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          state = await command('capture');
          if (state.page === '30') break;
        }
        assert.equal(state.page, '30');
        assert.match(state.screenshot, /^\/9j/);
        assert.equal(state.browserInput, true);
        assert.equal(state.viewportWidth, 412);
        assert.equal(state.viewportHeight, 855);
        await command('browserInput', { operation: 'text', text: 'Local preview' });
        state = await command('browserInput', { operation: 'key', key: 'Tab' });
        assert.equal(state.page, 'Local preview');
        state = await command('browserInput', { operation: 'resize', width: 1520, height: 980 });
        assert.equal(state.viewportWidth, 1520);
        assert.equal(state.viewportHeight, 980);
        assert.equal(state.page, 'Local preview');
        const lostFrame = t.mock.method(DebugSession.prototype, 'request', async () => {
          throw new DebugError(503, 'Private capture details', 'browser_capture_unavailable');
        });
        try {
          const failure = await debugRequest({ op: 'debug', id, sequence: sequence++, action: 'capture' });
          assert.deepEqual(failure, { accepted: false, browserFailure: 'browser_capture_unavailable' });
          assert.equal(lostFrame.mock.callCount(), 1);
        } finally {
          lostFrame.mock.restore();
        }
        assert.equal((await command('capture')).page, 'Local preview');
        await command('stop');
      }
    } finally {
      assert.equal((await debugRequest({ op: 'close', id })).accepted, true);
      core = codeActions(config, { read: true, write: true, shell: false });
    }
  }
  assert.equal((await run(sign('stage', ['readme.md', false]))).accepted, true);
  assert.equal((await run(sign('staged'))).result.files.length, 1);
  assert.equal((await run(sign('stage', ['readme.md', true]))).accepted, true);
  assert.equal((await run(sign('check', [review.revision]))).accepted, false);
  assert.equal((await run(sign('terminal', ['echo denied']))).accepted, false);
  const editBoth = lines.replace('row 1\n', 'first\n').replace('row 22\n', 'second\n');
  await writeFile(join(checkout, 'multi.txt'), editBoth);
  const both = (await run(sign('review'))).result;
  Object.assign(task, { review: both.revision });
  const selectSecond = (diff: typeof both) =>
    [diff.base, diff.revision, diff.diff.match(/^@@ -.*? @@/gm)[1]].join(':');
  const scope = (await run(sign('unstaged'))).result;
  const pick = selectSecond(scope);
  assert.equal((await run(sign('stageHunk', ['multi.txt', false, pick]))).accepted, true);
  assert.equal((await run(sign('stageHunk', ['multi.txt', false, pick]))).accepted, false);
  const staged = (await run(sign('staged'))).result;
  assert.match(staged.diff, /^\+second$/m);
  assert.doesNotMatch(staged.diff, /^\+first$/m);
  const undo = [staged.base, staged.revision, staged.diff.match(/^@@ -.*? @@/m)[0]].join(':');
  assert.equal((await run(sign('stageHunk', ['multi.txt', true, undo]))).accepted, true);
  assert.equal((await run(sign('staged'))).result.files.length, 0);
  assert.equal(await readFile(join(checkout, 'multi.txt'), 'utf8'), editBoth);
  await writeFile(join(checkout, 'readme.md'), 'external edit');
  assert.equal((await run(sign('verify'))).accepted, false);
  await symlink(source, join(checkout, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await run(sign('edit', ['escape/readme.md', 'bad', 'new', false]))).accepted, false);
  assert.equal(await readFile(file, 'utf8'), 'dirty\n');
  assert.equal(await readFile(join(source, 'unsaved.md'), 'utf8'), 'private');
  await configureCode(config, 'example');
  assert.equal((await run(sign('inspect'))).accepted, false);
});
