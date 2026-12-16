import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { applyPatch, parsePatch } from 'diff';
import { materializeDependency, prepareDependency } from './DependencyPatch.js';

const name = '@fixture/core';
const oldVersion = '1.9.2';
const version = '2.0.0';
const repo = 'demo/consumer';
const head = 'a'.repeat(40);
const rootTree = 'b'.repeat(40);
const label = 'patch ' + repo + ' ' + head + ' ' + name + '@' + version;
const source = 'https://api.github.com/repos/' + repo;
const bytes = gzipSync('synthetic, never unpacked or executed');
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const tarball = 'https://registry.npmjs.org/@fixture/core/-/core-2.0.0.tgz';
const release = { name, version, dist: { tarball, integrity } };
const credential = 'synthetic-credential';
const run = (step = label, signal = AbortSignal.timeout(5000)) => prepareDependency(step, credential, signal);

type Fields = Record<string, unknown>;
const key = 'node_modules/' + name;
const depends = { [name]: oldVersion };
function consumer() {
  const manifest = { name: 'demo', private: true, dependencies: depends };
  const packages = { '': { name: 'demo', dependencies: depends }, [key]: { version: oldVersion } };
  return { manifest, lock: { name: 'demo', lockfileVersion: 3, packages } };
}

function document(data: unknown, eol: string) {
  if (typeof data === 'string') return data;
  return JSON.stringify(data, null, eol ? 2 : 0).replaceAll('\n', eol) + eol;
}

function gitFile(path: string, text: string) {
  const data = Buffer.from(text);
  const sha = createHash('sha1')
    .update('blob ' + data.length + '\0')
    .update(data)
    .digest('hex');
  const entry = { path, sha, size: data.length, type: 'blob', mode: '100644' };
  return { entry, blob: { sha, content: data.toString('base64'), encoding: 'base64' } };
}

interface Fixture {
  manifest?: Fields | string;
  lock?: Fields | string;
  eol?: string;
  publication?: Fields;
  initial?: string;
  final?: string;
  truncated?: boolean;
  mode?: string;
  conflict?: string;
  corrupt?: boolean;
  archive?: Buffer;
}

function repository(options: Fixture) {
  const original = consumer();
  const manifest = document(options.manifest ?? original.manifest, options.eol ?? '\n');
  const lock = document(options.lock ?? original.lock, options.eol ?? '\n');
  const first = gitFile('package.json', manifest);
  const second = gitFile('package-lock.json', lock);
  const tree = [first.entry, second.entry];
  if (options.conflict) tree.push({ ...first.entry, path: options.conflict });
  if (options.mode) first.entry.mode = options.mode;
  if (options.corrupt) second.blob.content = Buffer.alloc(second.entry.size).toString('base64');
  return { manifest, lock, first, second, tree };
}

function fixture(options: Fixture = {}) {
  const { manifest, lock, first, second, tree } = repository(options);
  const commit = (sha: string) => [{ sha, commit: { tree: { sha: rootTree } } }];
  const answers = [
    Response.json(commit(options.initial ?? head)),
    Response.json({ sha: rootTree, truncated: !!options.truncated, tree }),
    Response.json(first.blob),
    Response.json(second.blob),
    Response.json(options.publication ?? release),
    new Response(new Uint8Array(options.archive ?? bytes)),
    Response.json(commit(options.final ?? head)),
  ];
  const calls: { url: string; options?: RequestInit }[] = [];
  globalThis.fetch = async (input, options) => {
    calls.push({ url: String(input), options });
    const response = answers.shift();
    assert.ok(response);
    return response;
  };
  return { calls, manifest, lock, tree };
}

function blocked(result: Awaited<ReturnType<typeof run>>) {
  assert.equal(result.done, false);
  assert.equal(result.patch, undefined);
  assert.ok(!result.detail.includes('fixture-private'));
}

describe('Isolated dependency preparation', () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
  });

  it('replays a deterministic, hash-bound two-file patch for compact, LF and CRLF inputs', async () => {
    for (const eol of ['', '\n', '\r\n']) {
      const { manifest, lock } = fixture({ eol });
      const result = await run();
      assert.equal(result.done, true);
      assert.ok(result.patch);
      assert.ok(result.detail.includes(createHash('sha256').update(result.patch).digest('hex')));
      assert.ok(result.detail.includes(head));
      const files = parsePatch(result.patch);
      assert.deepEqual(
        files.map((entry) => entry.newFileName),
        ['b/package.json', 'b/package-lock.json'],
      );
      const updated = JSON.parse(String(applyPatch(manifest, files[0])));
      const nextLock = JSON.parse(String(applyPatch(lock, files[1])));
      assert.deepEqual(updated, { ...consumer().manifest, dependencies: { [name]: version } });
      assert.deepEqual(nextLock.packages[''].dependencies, updated.dependencies);
      assert.deepEqual(nextLock.packages[key], { version, resolved: tarball, integrity });
      fixture({ eol });
      assert.deepEqual(await run(), result);
    }
  });

  it('re-resolves file contents only when the exact reviewed output still matches', async () => {
    const original = fixture();
    const result = await run();
    assert.ok(result.patch);
    assert.deepEqual(Object.keys(result).sort(), ['detail', 'done', 'patch']);
    fixture();
    const files = await materializeDependency(label, credential, AbortSignal.timeout(5000), result.patch);
    assert.deepEqual(
      files.map((file) => file.before),
      [original.manifest, original.lock],
    );
    fixture();
    await assert.rejects(
      materializeDependency(label, credential, AbortSignal.timeout(5000), result.patch + 'changed'),
      /diff changed/,
    );
    fixture({ final: 'c'.repeat(40) });
    await assert.rejects(
      materializeDependency(label, credential, AbortSignal.timeout(5000), result.patch),
      /diff changed/,
    );
  });

  it('sends only the requested coordinate to npm and makes pinned read-only GitHub requests', async () => {
    const { calls, tree } = fixture();
    const result = await run();
    assert.ok(result.done);
    assert.deepEqual(
      calls.map((call) => call.url),
      [
        source + '/commits?per_page=1',
        source + '/git/trees/' + rootTree,
        ...tree.map((entry) => source + '/git/blobs/' + entry.sha),
        'https://registry.npmjs.org/%40fixture%2Fcore/2.0.0',
        tarball,
        source + '/commits?per_page=1',
      ],
    );
    for (const { url, options } of calls) {
      assert.equal(options?.method ?? 'GET', 'GET');
      assert.equal(options?.redirect, 'error');
      assert.equal(options?.cache, 'no-store');
      assert.equal(
        new Headers(options?.headers).get('authorization'),
        url.startsWith(source) ? 'Bearer ' + credential : null,
      );
    }
    assert.ok(!JSON.stringify(result).includes(credential));
  });

  it('preserves direct development scope and omits unrelated scripts', async () => {
    const dev = { name: 'demo', devDependencies: depends };
    const packages = { '': dev, [key]: { version: oldVersion, dev: true } };
    const { lock } = fixture({
      manifest: { ...dev, scripts: { install: 'fixture-private' } },
      lock: { ...consumer().lock, packages },
      publication: { ...release, license: 'MIT', engines: { node: '>=22' } },
    });
    const result = await run();
    assert.ok(result.patch);
    assert.ok(!result.patch.includes('fixture-private'));
    const file = parsePatch(result.patch)[1];
    assert.deepEqual(JSON.parse(String(applyPatch(lock, file))).packages[key], {
      version,
      dev: true,
      resolved: tarball,
      integrity,
      license: 'MIT',
      engines: { node: '>=22' },
    });
  });

  it('stops before or after staging if the default branch changed', async () => {
    const changed = 'c'.repeat(40);
    for (const option of [{ initial: changed }, { final: changed }]) {
      const { calls } = fixture(option);
      blocked(await run());
      assert.equal(calls.length, option.initial ? 1 : 7);
    }
  });

  it('fails closed on links, competing lockfiles, truncated trees or mismatched Git object bytes', async () => {
    for (const option of [
      { truncated: true },
      { mode: '120000' },
      { mode: '100755' },
      { corrupt: true },
      { conflict: 'npm-shrinkwrap.json' },
      { conflict: 'yarn.lock' },
      { conflict: 'package-lock.json' },
    ]) {
      const { calls } = fixture(option);
      await assert.rejects(run(), { status: 'incomplete' });
      assert.ok(calls.every((call) => call.url.startsWith(source)));
    }
  });

  it('rejects package graphs requiring resolution, provider hooks and changed archive bytes', async () => {
    for (const fields of [
      { dependencies: { other: '1.0.0' } },
      { scripts: { postinstall: 'fixture-private' } },
      { peerDependencies: { other: '*' } },
      { bin: 'fixture-private' },
      { os: ['linux'] },
    ]) {
      fixture({ publication: { ...release, ...fields } });
      blocked(await run());
    }
    fixture({ archive: gzipSync('other') });
    blocked(await run());
  });

  it('rejects ambiguous declarations, nested or shared pins and unsupported lock formats', async () => {
    const { manifest, lock } = consumer();
    const { packages } = lock;
    for (const option of [
      { manifest: { ...manifest, dependencies: { [name]: '^' + oldVersion } } },
      { manifest: { ...manifest, workspaces: ['site'] } },
      { manifest: { ...manifest, overrides: { [name]: version } } },
      { lock: { ...lock, lockfileVersion: 2 } },
      { lock: { ...lock, packages: { ...packages, [key]: { version } } } },
      { lock: { ...lock, packages: { ...packages, ['node_modules/site/' + key]: packages[key] } } },
      { lock: { ...lock, packages: { ...packages, 'node_modules/site': { dependencies: depends } } } },
      {
        lock: {
          ...lock,
          packages: { ...packages, [key]: { version: oldVersion, resolved: 'file:fixture-private' } },
        },
      },
    ]) {
      fixture(option);
      blocked(await run());
    }
  });

  it('does not emit unrelated compact fields, duplicate keys, malformed JSON or unsafe text', async () => {
    const source = JSON.stringify(consumer().manifest);
    for (const manifest of [
      { ...consumer().manifest, scripts: { install: 'fixture-private' } },
      source.replace('{', '{"name":"fixture-private",'),
      '[fixture-private',
      '['.repeat(100) + ']'.repeat(100),
    ]) {
      fixture({ manifest, eol: '' });
      blocked(await run());
    }
  });

  it('does no I/O for invalid requests or a pre-aborted signal', async () => {
    const { calls } = fixture();
    for (const invalid of [
      label + ' extra',
      label.replace(repo, 'demo/../admin'),
      label.replace(head, 'HEAD'),
      label.replace(version, 'latest'),
      label.replace(version, '01.0.0'),
      label + '\n',
    ]) {
      await assert.rejects(run(invalid), { status: 'incomplete' });
    }
    await assert.rejects(run(label, AbortSignal.abort()), { name: 'AbortError' });
    assert.equal(calls.length, 0);
  });

  it('bounds provider responses and redacts provider errors', async () => {
    globalThis.fetch = async () => new Response(new Uint8Array(2 * 1024 * 1024 + 1));
    await assert.rejects(run(), { status: 'incomplete' });
    globalThis.fetch = async () =>
      new Response('fixture-private', { status: 429, headers: { 'Retry-After': '5' } });
    await assert.rejects(run(), { status: 'rate_limited', delay: 5000, message: 'rate_limited' });
    globalThis.fetch = async () => {
      throw new Error('fixture-private');
    };
    await assert.rejects(run(), { status: 'unavailable', message: 'unavailable' });
  });
});
