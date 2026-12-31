import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const extensionId = 'abcdefghijklmnopabcdefghijklmnop';
const build = fileURLToPath(new URL('../../demo/build.ts', import.meta.url));
const options = { encoding: 'utf8', windowsHide: true, stdio: 'pipe' } as const;

async function exportDemo(t: import('node:test').TestContext) {
  const temp = resolve(tmpdir());
  const directory = await mkdtemp(join(temp, 'gaia-review-test-'));
  const output = join(directory, 'standalone demo');
  t.after(async () => {
    assert.equal(dirname(resolve(directory)), temp);
    assert.match(basename(directory), /^gaia-review-test-[a-zA-Z0-9]+$/);
    await rm(directory, { recursive: true, force: true });
  });
  execFileSync(process.execPath, [build, output], options);
  return output;
}

test('exports a standalone companion without extension files, secrets or configurable endpoints', async (t) => {
  const output = await exportDemo(t);
  assert.deepEqual((await readdir(output)).sort(), ['LICENSE', 'README.md', 'demo.mjs', 'native']);
  const nativeFiles = ['host.mjs', 'register.mjs'];
  assert.deepEqual((await readdir(join(output, 'native'))).sort(), nativeFiles);
  for (const file of nativeFiles) {
    const script = join(output, 'native', file);
    const program = await readFile(script, 'utf8');
    assert.doesNotMatch(program, /node_modules|from ['"]\.|import\(['"]\./);
    assert.ok(!program.includes(dirname(build).replaceAll('\\', '/')));
    execFileSync(process.execPath, ['--check', script], options);
  }
  const bundle = await readFile(join(output, 'demo.mjs'), 'utf8');
  assert.match(bundle, /class DesktopShares|var DesktopShares = class/);
  // Zod embeds a schema identifier. It is a literal, not an outbound request.
  const schema = '"https://json-schema.org/draft/2020-12/schema"';
  assert.doesNotMatch(bundle.replaceAll(schema, '""'), /https:\/\/|child_process|node_modules/);
  assert.ok(!bundle.includes(dirname(build).replaceAll('\\', '/')));
  assert.match(await readFile(join(output, 'LICENSE'), 'utf8'), /Zod\s+MIT License/);
  assert.throws(() => execFileSync(process.execPath, [build, output], options), /new, empty output path/);
  const script = join(output, 'demo.mjs');
  for (const args of [['invalid'], [extensionId, 'http://127.0.0.1:1/']]) {
    assert.throws(() => execFileSync(process.execPath, [script, ...args], options), /extension ID/);
  }
});

async function waitFor<T>(result: () => T | undefined, label: string) {
  const deadline = Date.now() + 9000;
  do {
    const value = result();
    if (value) return value;
    await pause(20);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for ' + label);
}

// Simulate only Chrome's stdio port. Each listener or share launches the
// actual exported native host against the exported loopback service.
type Process = {
  child: import('node:child_process').ChildProcessWithoutNullStreams;
  done: Promise<unknown[]>;
};
type Message = {
  id?: string;
  lookup?: { id: string; selector: object; origins: string[]; allowSelectedHttps: boolean };
  input?: { op: string };
  connected?: boolean;
  stopped?: boolean;
  waiting?: string;
  controller?: 'human' | 'agent';
};

function nativePort(start: (...args: string[]) => Process, file: string, first: object) {
  const { child, done } = start('native/host.mjs', file, 'chrome-extension://' + extensionId + '/');
  const messages: Message[] = [];
  let buffer = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE();
      if (buffer.length < length + 4) break;
      messages.push(JSON.parse(buffer.subarray(4, length + 4).toString('utf8')));
      buffer = buffer.subarray(length + 4);
    }
  });
  function send(value: unknown) {
    const data = Buffer.from(JSON.stringify(value));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(data.length);
    child.stdin.write(Buffer.concat([header, data]));
  }
  send(first);
  return {
    child,
    send,
    done,
    messages,
    receive: (name: keyof Message) => waitFor(() => messages.find((m) => m[name]), name),
  };
}

async function respond(port: ReturnType<typeof nativePort>, page: string) {
  const command = await port.receive('input');
  assert.deepEqual(command.input, { op: 'read' });
  port.send({ id: command.id, frame: { page, width: 16, height: 16, jpeg: '/9j/AA==' } });
  await port.receive('stopped');
  assert.deepEqual(await port.done, [0, null]);
  assert.equal(port.messages.filter((m) => m.input).length, 1);
}

test(
  'loopback demo reads only the sample, handles refusal, closes shares and removes its key',
  {
    timeout: 35000,
  },
  async (t) => {
    const cwd = await exportDemo(t);
    const processes: Process[] = [];
    function start(...args: string[]) {
      const child = spawn(process.execPath, args, { cwd, windowsHide: true, timeout: 30000 });
      const done = once(child, 'close');
      processes.push({ child, done });
      return { child, done };
    }

    const { child, done } = start('demo.mjs', extensionId);
    let log = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        log += chunk;
      });
    const wait = (text: string) => waitFor(() => log.includes(text), text);
    try {
      await wait('Session expires');
      const file = /"([^"]+bridge.json)" --check/.exec(log)![1];
      const config = JSON.parse(await readFile(file, 'utf8'));
      const origin = /http:\/\/127\.0\.0\.1:\d+/.exec(log)![0];
      assert.deepEqual(config.origins, [origin]);
      assert.equal(config.allowSelectedHttps, false);
      assert.equal(config.endpoint, origin + '/code/browser-bridge');
      assert.equal(config.extensionId, extensionId);
      assert.equal(config.chatExtensionId, extensionId);
      const key = await stat(config.keyFile);
      assert.equal(key.size, 32);
      if (process.platform !== 'win32') assert.equal(key.mode & 0o077, 0);
      if (['darwin', 'win32'].includes(process.platform)) {
        // Validation only. No installation, registry access or Chrome profile.
        const source = fileURLToPath(new URL('../../native/register.ts', import.meta.url));
        for (const command of [source, 'native/register.mjs']) {
          const result = execFileSync(process.execPath, [command, file, '--check'], { ...options, cwd });
          assert.match(result, /No changes made/);
        }
      }

      const response = await fetch(origin);
      const page = await response.text();
      const title = /<title>(.+)<\/title>/.exec(page)![1];
      assert.match(title, /^GAIA Observatory [A-F0-9]{8}$/);
      assert.doesNotMatch(page, /<script|https?:\/\//);
      assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
      const text = title + '\n' + /<h1>(.+)<\/h1>/.exec(page)![1];
      assert.equal((await fetch(origin + '/chat', { method: 'POST' })).status, 404);
      const post = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
      assert.equal((await fetch(config.endpoint, post)).status, 403);
      assert.equal(
        (await fetch(config.endpoint, { ...post, headers: { ...post.headers, origin } })).status,
        403,
      );
      const wrong = nativePort(start, file, { origin: 'http://127.0.0.1:1' });
      assert.deepEqual(await wrong.done, [0, null]);
      assert.deepEqual(wrong.messages, []);
      child.stdin.write('click\nchat\n');
      await wait('Choose toolbar, chat or exit');
      await wait('Enable Connect from chat');
      child.stdin.write('toolbar\n');
      await wait('Share the sample tab');

      const toolbar = nativePort(start, file, { origin });
      await toolbar.receive('connected');
      child.stdin.write('toolbar\n');
      await respond(toolbar, text);
      await wait('Verified toolbar read of ' + title);
      await wait('Share closed.');
      const mismatch = nativePort(start, file, { origin });
      await mismatch.receive('connected');
      child.stdin.write('toolbar\n');
      await respond(mismatch, 'untrusted text');
      await wait('No content displayed');
      assert.doesNotMatch(log, /untrusted text/);

      const listener = nativePort(start, file, { listen: true });
      await wait('Chat listener connected');
      child.stdin.write('chat\n');
      const { lookup } = await listener.receive('lookup');
      assert.ok(lookup);
      child.stdin.write('toolbar\n');
      await wait('Finish the current request first');
      assert.deepEqual(lookup.selector, { title });
      assert.deepEqual(lookup.origins, [origin]);
      assert.equal(lookup.allowSelectedHttps, false);
      listener.send({ id: lookup.id, failed: true, denied: true });
      await wait('Chrome access was declined');
      child.stdin.write('chat\n');
      const second = await waitFor(
        () => listener.messages.find((m) => m.lookup && m.lookup.id !== lookup.id)?.lookup,
        'fresh title request',
      );
      assert.deepEqual(second.selector, { title });
      listener.send({ id: second.id, pending: true });
      assert.equal((await listener.receive('waiting')).waiting, second.id);
      const chat = nativePort(start, file, { origin, request: second.id });
      await chat.receive('connected');
      listener.send({ id: second.id });
      await respond(chat, text);
      await wait('Verified chat read of ' + title);
      assert.ok(chat.messages.some((m) => m.controller === 'agent'));
      listener.child.stdin.end();
      assert.deepEqual(await listener.done, [0, null]);
      child.stdin.write('exit\n');
      assert.deepEqual(await done, [0, null]);
      await assert.rejects(stat(config.keyFile), { code: 'ENOENT' });
      await assert.rejects(stat(file), { code: 'ENOENT' });
    } finally {
      if (child.exitCode === null) child.stdin.end();
      for (const port of processes.slice(1)) if (port.child.exitCode === null) port.child.kill();
      await Promise.allSettled(processes.map((entry) => entry.done));
    }
  },
);
