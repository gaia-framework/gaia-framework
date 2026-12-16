import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { applyPatch, parsePatch } from 'diff';
import { materializeDependency, prepareDependency } from './DependencyPatch.js';
import { solve, type LockName } from './IsolatedResolver.js';

const image = process.env.GAIA_TEST_RESOLVER_IMAGE;
const head = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const root = 'https://api.github.com/repos/fixture/consumer';
const manifest = 'packages/client/package.json';
const token = 'fixture-credential';
const label = 'patch fixture/consumer ' + head + ' packages/client is-odd@3.0.1 @types/ms@2.1.0';

function file(path: string, body: string) {
  const bytes = Buffer.from(body);
  const sha = createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex');
  return {
    entry: { path, mode: '100644', type: 'blob', sha, size: bytes.length },
    blob: { sha, encoding: 'base64', content: bytes.toString('base64') },
  };
}

/** GitHub is read from a private in-process snapshot. Package metadata and bytes come from real public npm. */
function syntheticGit(files: Record<string, string>, fetchRegistry: typeof fetch): typeof fetch {
  const blobs = Object.entries(files).map(([path, body]) => file(path, body));
  return async (input, options) => {
    const url = String(input);
    assert.equal(options?.method ?? 'GET', 'GET');
    if (url.startsWith('https://registry.npmjs.org/')) {
      assert.equal(new Headers(options?.headers).has('authorization'), false);
      assert.ok(!url.includes('fixture'));
      return fetchRegistry(input, options);
    }
    assert.ok(url.startsWith(root + '/'));
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer ' + token);
    if (url === root + '/commits?per_page=1')
      return Response.json([{ sha: head, commit: { tree: { sha: tree } } }]);
    if (url === root + '/git/trees/' + tree || url === root + '/git/trees/' + tree + '?recursive=1')
      return Response.json({ sha: tree, truncated: false, tree: blobs.map(({ entry }) => entry) });
    const found = blobs.find(({ entry }) => url === root + '/git/blobs/' + entry.sha);
    assert.ok(found);
    return Response.json(found.blob);
  };
}

async function fixture(lock: LockName, signal: AbortSignal) {
  const files: Record<string, string> = {
    'package.json':
      JSON.stringify({ name: 'demo', private: true, workspaces: ['packages/*'] }, null, 2) + '\n',
    [manifest]:
      JSON.stringify(
        {
          name: 'consumer',
          version: '1.0.0',
          dependencies: { 'is-odd': '^2.0.0' },
          devDependencies: { '@types/ms': '0.7.34' },
          scripts: { install: 'fixture-private' },
        },
        null,
        2,
      ) + '\n',
  };
  if (lock === 'pnpm-lock.yaml') files['pnpm-workspace.yaml'] = 'packages:\n  - "packages/*"\n';
  if (lock === 'yarn.lock') files[lock] = '';
  files[lock] = await solve({ lock, files }, image!, signal);
  return files;
}

(image ? describe : describe.skip)('Disposable package manager integration', function () {
  this.timeout(180000);
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
  });
  for (const lock of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'] as const) {
    it('resolves two workspace dependencies and transitive changes in ' + lock, async () => {
      const signal = AbortSignal.timeout(170000);
      const files = await fixture(lock, signal);
      globalThis.fetch = syntheticGit(files, original);
      const result = await prepareDependency(label, token, signal, image);
      assert.ok(result.done && result.patch, result.detail);
      assert.ok(!result.patch.includes('fixture-private'));
      assert.ok(result.patch.includes('is-number'));
      const changes = await materializeDependency(label, token, signal, result.patch, image);
      assert.deepEqual(
        changes.map((row) => row.path),
        [manifest, lock],
      );
      const patches = parsePatch(result.patch);
      for (const [index, change] of changes.entries()) {
        assert.equal(applyPatch(files[change.path], patches[index]), change.after);
      }
      assert.deepEqual(JSON.parse(changes[0].after), {
        ...JSON.parse(files[manifest]),
        dependencies: { 'is-odd': '3.0.1' },
        devDependencies: { '@types/ms': '2.1.0' },
      });
      assert.ok(changes[1].after.includes('6.0.0'));
      assert.ok(!changes[1].after.includes('127.0.0.1'));
    });
  }
});
