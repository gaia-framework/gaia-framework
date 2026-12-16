import assert from 'node:assert/strict';
import { verifiesPatchLock } from '../release/Dependency.js';
import { patchTarget } from '../../domain/PatchTarget.js';
import { archiveDigest, pins, verifyGraph } from './GraphIntegrity.js';
import { dockerOptions, solve } from './IsolatedResolver.js';
import { PreparationBlocked } from './ManifestPatch.js';
import { manifest, parseLock, solverManifest, updateManifest, workspaces } from './Project.js';
import { RegistryBroker, registryRequest } from './RegistryBroker.js';

const head = 'a'.repeat(40);
const image = 'sha256:' + 'b'.repeat(64);
const prefix = 'patch vendor/app ' + head + ' ';
const npm = 'https://registry.npmjs.org/';
const dependency = {
  name: 'library',
  version: '2.0.0',
  dist: { tarball: npm + 'library/-/library-2.0.0.tgz', integrity: archiveDigest(Buffer.from('archive')) },
};
const signal = AbortSignal.timeout(30000);

describe('Isolated resolution safeguards', () => {
  it('accepts distinct explicit versions and one root or workspace destination', () => {
    assert.deepEqual(patchTarget(prefix + '@org/a@1.0.0'), {
      repo: 'vendor/app',
      head,
      workspace: '.',
      coordinates: ['@org/a@1.0.0'],
    });
    assert.deepEqual(patchTarget(prefix + 'apps/demo a@1.0.0 @org/b@2.3.4-rc.1'), {
      repo: 'vendor/app',
      head,
      workspace: 'apps/demo',
      coordinates: ['a@1.0.0', '@org/b@2.3.4-rc.1'],
    });
    for (const value of [
      '../private a@1.0.0',
      'a@1.0.0 a@2.0.0',
      'a@^1.0.0',
      './x a@1.0.0',
      'apps//x a@1.0.0',
      'a@1.0.0\n',
      'a@01.2.3',
      'a@1.2.3-01',
      'a@1.2.3-rc..1',
      Array.from('abcdefg', (name) => name + '@1.0.0').join(' '),
    ])
      assert.equal(patchTarget(prefix + value), undefined);
  });

  it('binds an unnamed Yarn root to a single generated root descriptor', () => {
    const name = 'root-workspace-0b6124@workspace:.';
    const row = { resolution: name, dependencies: { library: 'npm:2.0.0' } };
    const lock = {
      __metadata: { version: 8 },
      [name]: row,
      'library@npm:2.0.0': { resolution: 'library@npm:2.0.0', version: '2.0.0' },
    };
    const request = {
      kind: 'dependency' as const,
      repo: 'vendor/app',
      commit: head,
      name: 'library',
      version: '2.0.0',
      specifier: '2.0.0',
      section: 'dependencies',
      workspace: '.',
    };
    assert.ok(verifiesPatchLock('yarn.lock', lock, request));
    assert.ok(
      !verifiesPatchLock('yarn.lock', { ...lock, 'root-workspace-222222@workspace:.': row }, request),
    );
    assert.ok(!verifiesPatchLock('yarn.lock', lock, { ...request, workspace: 'packages/app' }));
  });

  it('pins a range without changing scripts, local workspace links or unrelated sections', () => {
    const original = {
      name: 'client',
      scripts: { install: 'must not run' },
      publishConfig: { registry: 'private' },
      private: true,
      dependencies: { other: 'workspace:*' },
      optionalDependencies: { library: '~1.3.0' },
    };
    const text = JSON.stringify(original, null, 2).replaceAll('\n', '\r\n') + '\r\n';
    const changed = updateManifest(text, [dependency]);
    assert.equal(changed.after, text.replace('~1.3.0', '2.0.0'));
    const safe = JSON.parse(solverManifest(changed.project));
    assert.equal(safe.scripts, undefined);
    assert.equal(safe.publishConfig, undefined);
    assert.deepEqual(safe.dependencies, original.dependencies);
  });

  it('blocks undeclared and duplicate edits, file sources, executable policy and unsupported patterns', () => {
    const project = { dependencies: { library: '1.0.0' } };
    assert.throws(
      () => manifest('{"dependencies":{},"dependencies":{"library":"1.0.0"}}'),
      PreparationBlocked,
    );
    for (const bad of [
      {},
      { ...project, peerDependencies: project.dependencies },
      { ...project, devDependencies: project.dependencies },
    ])
      assert.throws(() => updateManifest(JSON.stringify(bad, null, 2), [dependency]), PreparationBlocked);
    for (const bad of [
      { dependencies: { library: 'file:../lib' } },
      { overrides: { library: 'https://example.invalid/file.tgz' } },
      { pnpm: { patchedDependencies: {} } },
      { resolutions: { library: 'exec:command' } },
    ])
      assert.throws(() => solverManifest(bad), PreparationBlocked);
    for (const path of ['../lib', '**', 'apps/**/client', 'node_modules/foo', '/etc', 'x\\y'])
      assert.throws(() => workspaces({ workspaces: [path] }), PreparationBlocked);
    assert.deepEqual(workspaces({ workspaces: { packages: ['apps/*', 'packages/*'] } }), [
      'apps/*',
      'packages/*',
    ]);
    assert.deepEqual(workspaces({}, 'packages:\n  - "apps/*"'), ['apps/*']);
    assert.throws(() => workspaces({}, 'packages: []\nconfigDependencies: {}'), PreparationBlocked);
  });

  it('isolates all resolver commands and rejects tags, malformed digests and cancellation before Docker', async () => {
    const args = dockerOptions(image);
    for (const arg of [
      '--read-only',
      '--network=none',
      '--pull=never',
      '--cap-drop=ALL',
      '--user=1000:1000',
      '--log-driver=none',
      '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=256m,mode=0700,uid=1000,gid=1000',
    ])
      assert.ok(args.includes(arg));
    assert.equal(args.at(-1), image);
    assert.equal(
      args.some((arg) => arg.startsWith('--volume') || arg.startsWith('--mount')),
      false,
    );
    assert.deepEqual(dockerOptions('ghcr.io/gaia/solver@' + image).at(-1), 'ghcr.io/gaia/solver@' + image);
    for (const pin of ['image:latest', '--privileged', image + ' --network=host', 'sha256:deadbeef'])
      assert.throws(() => dockerOptions(pin), PreparationBlocked);
    await assert.rejects(solve({ lock: 'yarn.lock', files: {} }, image, AbortSignal.abort()), {
      name: 'AbortError',
    });
  });

  it('limits registry requests to anonymous canonical npm package and archive paths', async () => {
    const broker = new RegistryBroker(new Map());
    for (const path of [
      '/../config',
      '/%2e%2e',
      '/pkg?private',
      '//example.invalid',
      '/lib/-/other-2.0.0.tgz',
      '/user:pass@example.invalid',
      '/@org%252fpkg',
      '/pkg/-/pkg-2.tgz\n',
      '/-/v1/search',
    ])
      await assert.rejects(broker.read(path, signal), PreparationBlocked);
    assert.equal(registryRequest('/@scope%2fpkg')?.url, npm + '%40scope%2Fpkg');
    assert.equal(registryRequest('/@scope%2fpkg/-/pkg-1.0.0.tgz')?.url, npm + '@scope/pkg/-/pkg-1.0.0.tgz');
  });

  it('rejects substituted archive bytes, lock integrity mismatches and oversized recalculations', async () => {
    const pin = {
      coordinate: 'library@2.0.0',
      integrity: dependency.dist.integrity,
      url: dependency.dist.tarball,
    };
    const verify = (patch: (typeof pin)[], hashes = new Map<string, string>()) =>
      verifyGraph([], patch, [dependency], hashes, signal);
    await verify([pin]);
    await assert.rejects(verify([{ ...pin, integrity: 'other' }]), PreparationBlocked);
    await assert.rejects(verify([{ ...pin, url: npm + 'other/-/other-2.0.0.tgz' }]), PreparationBlocked);
    await assert.rejects(verify([pin], new Map([[pin.url, 'altered']])), PreparationBlocked);
    await assert.rejects(
      verify(Array.from({ length: 65 }, (_, index) => ({ ...pin, coordinate: 'library@2.0.' + index }))),
      PreparationBlocked,
    );
  });

  it('checks nested and linked npm installs, pnpm registry policy and Yarn built-in patches', () => {
    const packages = {
      'packages/client': {},
      'node_modules/client': { link: true, resolved: 'packages/client' },
      'node_modules/foo/node_modules/library': {
        version: '2.0.0',
        resolved: dependency.dist.tarball,
        integrity: dependency.dist.integrity,
      },
    };
    assert.equal(pins('package-lock.json', { packages })[0].coordinate, 'library@2.0.0');
    assert.throws(
      () =>
        pins('package-lock.json', {
          packages: { 'node_modules/client': { link: true, resolved: '../secret' } },
        }),
      PreparationBlocked,
    );
    assert.throws(
      () => pins('pnpm-lock.yaml', { packages: { 'client@1': { resolution: { directory: '..' } } } }),
      PreparationBlocked,
    );
    assert.throws(
      () => pins('yarn.lock', { client: { resolution: 'client@file:../../secret' } }),
      PreparationBlocked,
    );
    assert.throws(() => parseLock('pnpm-lock.yaml', 'a: &a []\nb: *a'), PreparationBlocked);
    assert.deepEqual(
      pins('yarn.lock', {
        client: { resolution: 'client@workspace:.' },
        lib: { resolution: 'lib@patch:lib@npm%3A1.2.3#optional!builtin<compat/lib>' },
      }),
      [],
    );
  });
});
