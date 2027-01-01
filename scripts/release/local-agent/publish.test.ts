import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { publish } from './publish.ts';

const tag = 'v1.20.0';
const sha = 'd'.repeat(40);
const repo = 'gaia-framework/gaia-framework';
const windows = { x64: ['gaia-local-agent-v1.20.0-win-x64.msi', 'gaia-local-agent-v1.20.0-win-x64.zip'] };
const macos = { x64: ['gaia-local-agent-v1.20.0-macos-x64.pkg'], arm64: ['gaia-local-agent-v1.20.0-macos-arm64.pkg'] };
const linux = {
  x64: ['gaia-local-agent_1.20.0_amd64.deb', 'gaia-local-agent-1.20.0-1.x86_64.rpm', 'gaia-local-agent-1.20.0-r0.x86_64.apk'],
  arm64: ['gaia-local-agent_1.20.0_arm64.deb', 'gaia-local-agent-1.20.0-1.aarch64.rpm', 'gaia-local-agent-1.20.0-r0.aarch64.apk'],
};
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function fixture(t: TestContext, platform: 'windows' | 'macos' | 'linux' = 'windows') {
  const root = mkdtempSync(join(tmpdir(), 'gaia-installer-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = (arch: string) => join(root, 'incoming', `installer-${platform}-${arch}`);
  const dist = join(root, 'downloads');
  const files = { windows, macos, linux }[platform];
  for (const [arch, names] of Object.entries(files)) {
    mkdirSync(folder(arch), { recursive: true });
    for (const name of names) writeFileSync(join(folder(arch), name), 'package ' + name);
  }
  const env = { GITHUB_SHA: sha, GITHUB_REF_NAME: tag, GITHUB_REF: 'refs/tags/' + tag,
    GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: 'workflow_dispatch' };
  const state = { sha, draft: false, prerelease: false, tamper: false, validProof: false };
  const assets = new Map<string, Buffer>();
  function gh(...args: string[]) {
    assert.ok(!args.includes('--clobber'));
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    if (args[0] === 'api') {
      if (args[1] === `repos/${repo}/commits/refs/tags/${tag}`) return state.sha;
      assert.equal(args[1], `repos/${repo}/releases/tags/${tag}`);
      return JSON.stringify({ ...state, tag_name: tag, assets: [...assets].map(([name, data]) =>
        ({ name, size: data.length, state: 'uploaded', digest: 'sha256:' + hash(data) })) });
    }
    assert.equal(value('--repo'), repo);
    if (args[0] === 'attestation') {
      assert.equal(value('--signer-workflow'), repo + '/.github/workflows/local-agent-installers.yml');
      assert.equal(value('--source-ref'), env.GITHUB_REF);
      assert.equal(value('--source-digest'), sha);
      assert.ok(args.includes('--deny-self-hosted-runners'));
      const subject = [{ name: state.validProof ? basename(args[2]) : 'other', digest: { sha256: hash(readFileSync(args[2])) } }];
      return JSON.stringify([{ verificationResult: { statement: { subject } } }]);
    }
    assert.equal(args[0], 'release');
    assert.equal(args[2], tag);
    if (args[1] === 'upload') {
      const name = basename(args[3]);
      assert.ok(!assets.has(name));
      assets.set(name, readFileSync(args[3]));
    } else {
      assert.equal(args[1], 'download');
      writeFileSync(value('--output'), state.tamper ? 'corrupt' : assets.get(value('--pattern'))!);
    }
    return '';
  }
  const run = (stage: string) => publish(stage, platform, root, env, gh);
  return { assets, state, env, dist, folder, files, run };
}

for (const platform of ['windows', 'macos', 'linux'] as const) {
  test(`${platform} validates its complete inventory and uploads verified checksums last, including on retry`, async t => {
    const { assets, files, run } = fixture(t, platform);
    await run('prepare');
    assert.equal(assets.size, 0);
    await run('upload');
    await run('upload');
    const names = Object.values(files).flat().sort((left, right) => left.localeCompare(right, 'en'));
    const receipt = `gaia-local-agent-v1.20.0-${platform}-SHA256SUMS.txt`;
    assert.deepEqual([...assets.keys()], [...names, receipt]);
    assert.equal(assets.get(receipt)?.toString(), names.map(name => hash(assets.get(name)!) + '  ' + name + '\n').join(''));
  });
}

test('missing architecture, extra file and empty file are rejected before attestation', async t => {
  const mac = fixture(t, 'macos');
  rmSync(mac.folder('arm64'), { recursive: true });
  await assert.rejects(mac.run('prepare'), /inventory/);
  const win = fixture(t);
  writeFileSync(join(win.folder('x64'), 'credentials'), 'unexpected');
  await assert.rejects(win.run('prepare'), /inventory/);
  const deb = fixture(t, 'linux');
  writeFileSync(join(deb.folder('x64'), linux.x64[0]), '');
  await assert.rejects(deb.run('prepare'), /Empty file/);
});

test('only stable upstream release dispatches can prepare a publication', async t => {
  const { state, env, run } = fixture(t);
  state.draft = true;
  await assert.rejects(run('prepare'), /stable release/);
  state.draft = false;
  state.prerelease = true;
  await assert.rejects(run('prepare'), /stable release/);
  state.prerelease = false;
  for (const key of Object.keys(env)) {
    await assert.rejects(publish('prepare', 'linux', '', { ...env, [key]: 'invalid' }, () => assert.fail()), /official release/);
  }
  await assert.rejects(publish('prepare', 'other', '', env, () => assert.fail()), /platform/);
});

test('rechecks the tag, files and checksum list before any upload', async t => {
  const { assets, state, dist, run } = fixture(t);
  await run('prepare');
  state.sha = 'b'.repeat(40);
  await assert.rejects(run('upload'), /tag moved/);
  state.sha = sha;
  writeFileSync(join(dist, windows.x64[0]), 'replacement');
  await assert.rejects(run('upload'), /changed/);
  assert.equal(assets.size, 0);
});

test('download failures leave no receipt and recover without replacing the first installer', async t => {
  const { state, assets, run } = fixture(t);
  await run('prepare');
  state.tamper = true;
  await assert.rejects(run('upload'), /download mismatch/);
  assert.deepEqual([...assets.keys()], [windows.x64[0]]);
  state.tamper = false;
  await run('upload');
  assert.equal(assets.size, 3);
});

test('a rebuild reuses timestamped signatures only with original workflow proof', async t => {
  const { assets, state, dist, run } = fixture(t);
  const old = Buffer.from('signed yesterday');
  assets.set(windows.x64[0], old);
  await assert.rejects(run('prepare'), /provenance/);
  rmSync(dist, { recursive: true });
  state.validProof = true;
  await run('prepare');
  assert.deepEqual(readFileSync(join(dist, windows.x64[0])), old);
  await run('upload');
  assets.set(windows.x64[0], Buffer.from('different'));
  await assert.rejects(run('upload'), /Refusing to replace/);
});
