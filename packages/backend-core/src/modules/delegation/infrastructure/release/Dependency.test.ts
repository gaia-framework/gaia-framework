import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { releaseEvidence } from '../ReleaseEvidence.js';

const commit = 'a'.repeat(40);
const root = 'b'.repeat(40);
const packages = 'c'.repeat(40);
const app = 'd'.repeat(40);
const declaration = { name: 'web', dependencies: { '@org/sdk': '^1.1.0' } };
const installation = 'node_modules/@org/sdk';
const version = '1.2.3';
const npm = { lockfileVersion: 3, packages: { 'packages/web': declaration, [installation]: { version } } };
const yarn = {
  __metadata: { version: 8 },
  'web@workspace:*, web@workspace:packages/web': {
    resolution: 'web@workspace:packages/web',
    dependencies: { '@org/sdk': 'npm:^1.1.0' },
  },
  '@org/sdk@npm:1.2.3, @org/sdk@npm:^1.1.0': { version, resolution: '@org/sdk@npm:' + version },
};
const pnpm = {
  lockfileVersion: '9.0',
  importers: { 'packages/web': { dependencies: { '@org/sdk': { version, specifier: '^1.1.0' } } } },
  packages: { '@org/sdk@1.2.3': {} },
  snapshots: { '@org/sdk@1.2.3': {} },
};

interface Options {
  name?: string;
  declaration?: object;
  lock?: object;
  folder?: string;
  localLock?: boolean;
  link?: boolean;
  corruptBlob?: boolean;
  wrongTree?: boolean;
  truncated?: boolean;
}

function contents(path: string, value: object) {
  const text = Buffer.from(JSON.stringify(value));
  const sha = createHash('sha1')
    .update('blob ' + text.length + '\0')
    .update(text)
    .digest('hex');
  return {
    entry: { path, size: text.length, mode: '100644', sha },
    blob: { sha, encoding: 'base64', content: text.toString('base64') },
  };
}

function installed(options: Options = {}) {
  const folder = options.folder ?? 'packages/web';
  const manifest = contents('package.json', options.declaration ?? declaration);
  const lock = contents(options.name ?? 'package-lock.json', options.lock ?? npm);
  const directory = (path: string, sha: string) => ({ path, sha, mode: '040000' });
  const files = [manifest.entry];
  if (options.localLock) files.push(lock.entry);
  if (options.link) manifest.entry.mode = '120000';
  const rootFiles = folder === '.' ? files : [directory('packages', packages)];
  const source = new Map<string, unknown>([
    ['/git/commits/' + commit, { sha: commit, tree: { sha: root } }],
    ['/git/trees/' + root, { sha: root, tree: [...rootFiles, lock.entry], truncated: false }],
    ['/git/trees/' + packages, { sha: packages, tree: [directory('web', app)], truncated: false }],
    [
      '/git/trees/' + app,
      { sha: options.wrongTree ? packages : app, tree: files, truncated: !!options.truncated },
    ],
    ['/git/blobs/' + lock.entry.sha, lock.blob],
    ['/git/blobs/' + manifest.entry.sha, manifest.blob],
  ]);
  if (options.corruptBlob) {
    const altered = { ...declaration, name: 'bot' };
    manifest.blob.content = contents('package.json', altered).blob.content;
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.github.com');
    assert.equal(init?.redirect, 'error');
    assert.match(url.pathname, /^\/repos\/org\/project\/git\//);
    const data = source.get(url.pathname.slice('/repos/org/project'.length));
    assert.ok(data);
    return Response.json(data);
  };
  const label = 'dependency org/project ' + commit + ' ' + folder + ' @org/sdk@' + version;
  return releaseEvidence(label, 'fixture', AbortSignal.timeout(1000));
}

describe('Dependency resolution at a pinned GitHub commit', () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
  });

  it('binds npm v2 and v3 to the importer and nearest installed package', async () => {
    for (const lockfileVersion of [2, 3]) {
      const lock = { ...npm, lockfileVersion };
      assert.equal((await installed({ lock })).done, true);
      const packages = { ...lock.packages, ['packages/web/' + installation]: { version: '1.2.2' } };
      assert.equal((await installed({ lock: { ...lock, packages } })).done, false);
    }
  });

  it('supports root manifests and selects the workspace pnpm importer or Yarn Berry descriptor', async () => {
    const packages = { '': declaration, [installation]: { version } };
    assert.equal((await installed({ folder: '.', lock: { ...npm, packages } })).done, true);
    assert.equal((await installed({ name: 'yarn.lock', lock: yarn })).done, true);
    assert.equal((await installed({ name: 'pnpm-lock.yaml', lock: pnpm })).done, true);
  });

  it('rejects unrelated installations, version conflicts, ambiguous importers and overlapping local lockfiles', async () => {
    for (const options of [
      { name: 'pnpm-lock.yaml', lock: { ...pnpm, importers: {} } },
      { name: 'pnpm-lock.yaml', lock: { ...pnpm, snapshots: {} } },
      { name: 'yarn.lock', lock: { ...yarn, '@org/sdk@npm:^1.1.0': { version } } },
      { name: 'yarn.lock', lock: { ...yarn, 'web@workspace:*, web@workspace:packages/web': {} } },
      { lock: { ...npm, packages: { [installation]: { version } } } },
      { lock: { ...npm, packages: { ...npm.packages, [installation]: { version, link: true } } } },
      { lock: { ...npm, packages: { ...npm.packages, [installation]: { version, name: 'unrelated' } } } },
      { declaration: { ...declaration, dependencies: { '@org/sdk': '^2.0.0' } } },
      { declaration: { ...declaration, devDependencies: declaration.dependencies } },
      { folder: 'packages/different' },
      { localLock: true },
    ])
      assert.equal((await installed(options)).done, false);
  });

  it('fails closed on symlinks, substituted blobs, changed trees and truncated listings', async () => {
    for (const options of [{ link: true }, { corruptBlob: true }, { wrongTree: true }, { truncated: true }]) {
      const evidence = await installed(options);
      assert.equal(evidence.done, false);
      assert.match(evidence.detail, /incomplete or inconsistent/);
    }
  });
});
