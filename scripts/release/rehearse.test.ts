import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { assertEntryPoints } from './archive.ts';
import { publicationTag } from './registry.ts';

test('packed entry points include ESM, string binaries and nested export conditions', () => {
  const files = new Set(['index.js']);
  for (const target of [{ module: './missing.js' }, { bin: 'missing.js' }, { exports: { '.': { import: './index.js', types: './missing.d.ts' } } }]) {
    assert.throws(() => assertEntryPoints({ name: 'fixture', main: 'index.js', ...target }, files), /missing/);
  }
});

test('npm retries preserve published bytes and never move rc or latest backward', () => {
  for (const [channel, older, newer] of [['rc', '1.0.0-rc.2', '1.0.0-rc.10'], ['latest', '2.9.0', '2.10.0']]) {
    const pkg = { name: '@gaia-framework/sample', version: older, filename: 'sample.tgz', integrity: 'same' };
    const registry = { versions: {}, 'dist-tags': { [channel]: newer } };
    assert.equal(publicationTag(pkg, channel, registry), 'version-' + older);
    assert.equal(publicationTag({ ...pkg, version: newer }, channel, { ...registry, 'dist-tags': { [channel]: older } }), channel);
    assert.equal(publicationTag(pkg, channel, { versions: {}, 'dist-tags': {} }), channel);
    const published = { ...registry, versions: { [older]: { dist: { integrity: 'same' } } } };
    assert.equal(publicationTag(pkg, channel, published), undefined);
    assert.throws(() => publicationTag({ ...pkg, integrity: 'different' }, channel, published), /different bytes/);
  }
});

const root = resolve(import.meta.dirname, '../..');

test('review, RC, retry and stable release against a disposable Git remote', { timeout: 240_000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'gaia-package-release-'));
  const cwd = join(temp, 'work');
  const remote = join(temp, 'remote.git');
  mkdirSync(cwd);
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
  const env = { ...process.env, YARN_ENABLE_IMMUTABLE_INSTALLS: 'false', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(temp, 'gitconfig'), GITHUB_OUTPUT: join(temp, 'outputs'), GITHUB_STEP_SUMMARY: join(temp, 'summary') };
  const run = (cmd: string, args: string[], extra: Record<string, string> = {}) =>
    execFileSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const git = (...args: string[]) => run('git', args);
  const node = (...args: string[]) => run(process.execPath, args);
  const put = (path: string, value: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), value);
  };
  const read = (path: string) => readFileSync(join(cwd, path), 'utf8');
  const commit = (subject: string) => { git('add', '.'); git('commit', '-m', subject); return git('rev-parse', 'HEAD'); };
  const branch = 'release/1.1.0';
  const bash = process.platform === 'win32' ? join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git/bin/bash.exe') : 'bash';
  const prepare = (sha: string, mode: string) => run(bash, ['scripts/release/prepare.sh'], { GITHUB_REF_NAME: branch, GITHUB_SHA: sha, MODE: mode });
  const checkRef = (kind: string, ref: string, revision: string) =>
    run(bash, ['scripts/release/check-container-ref.sh', kind, ref, revision]);
  const note = (id: string, bump: string) => put('.changeset/' + id + '.md', `---\n"@gaia-framework/sample": ${bump}\n---\n\n${id}\n`);

  async function verifyBetaGate(ref: string, push: string) {
    const sha = git('rev-parse', 'HEAD');
    let evidenceSha = sha;
    let conclusion: string | null = null;
    let receiptConclusion = 'success';
    let status = 200;

    const server = createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer fixture') {
        res.writeHead(401).end();
        return;
      }

      const url = new URL(req.url!, 'http://localhost');
      const params = url.searchParams;
      res.statusCode = status;

      if (url.pathname === '/repos/test/gaia/actions/workflows/package-versions.yml/runs') {
        const matches =
          params.get('branch') === ref &&
          params.get('event') === 'push' &&
          params.get('head_sha') === push;

        res.end(JSON.stringify({ workflow_runs: matches ? [{ id: 42 }] : [] }));
      } else if (
        url.pathname === '/repos/test/gaia/actions/runs/42/jobs' &&
        params.get('filter') === 'latest'
      ) {
        const job = {
          name: 'publish-container-beta / publish',
          conclusion,
          steps: [
            {
              name: 'Upload the container release manifest for ' + evidenceSha,
              conclusion: receiptConclusion,
            },
          ],
        };

        res.end(JSON.stringify({ jobs: [job] }));
      } else {
        res.writeHead(404).end();
      }
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    try {
      const address = server.address();
      assert(address && typeof address !== 'string');

      const finalize = () => promisify(execFile)(bash, ['scripts/release/prepare.sh'], {
        cwd,
        env: {
          ...env,
          GITHUB_REPOSITORY: 'test/gaia',
          BETA_PUBLICATION_TOKEN: 'fixture',
          GITHUB_API_URL: 'http://127.0.0.1:' + address.port,
          GITHUB_REF_NAME: ref,
          GITHUB_SHA: sha,
          MODE: 'stable',
          REQUIRE_PUBLISHED_BETA: 'true',
        },
      });

      for (conclusion of [null, 'failure', 'cancelled', 'skipped']) {
        await assert.rejects(finalize(), /Wait for the Package versions beta publish job/);
      }

      conclusion = 'success';
      evidenceSha = git('rev-parse', 'HEAD^');
      await assert.rejects(finalize(), /Wait for the Package versions beta publish job/);

      evidenceSha = sha;
      receiptConclusion = 'skipped';
      await assert.rejects(finalize(), /Wait for the Package versions beta publish job/);

      receiptConclusion = 'success';
      status = 503;
      await assert.rejects(finalize(), /HTTP 503/);

      assert.equal(git('ls-remote', 'origin', 'refs/heads/' + ref).split(/\s+/)[0], sha);
      assert.equal(git('status', '--porcelain'), '');

      status = 200;
      await finalize();

      assert.equal(git('rev-parse', 'HEAD^'), sha);
      assert.equal(git('ls-remote', 'origin', 'refs/heads/' + ref).split(/\s+/)[0], git('rev-parse', 'HEAD'));
    } finally {
      server.close();
    }
  }

  git('init', '--bare', remote);
  git('init', '-b', 'main');
  git('config', 'user.name', 'GAIA release test');
  git('config', 'user.email', 'test@example.invalid');
  git('remote', 'add', 'origin', remote);
  for (const file of ['.changeset/config.json', '.yarn/releases', 'scripts/release', 'yarn.lock']) {
    cpSync(join(root, file), join(cwd, file), { recursive: true });
  }
  put('.yarnrc.yml', 'nodeLinker: node-modules\n');
  put('.gitignore', 'node_modules/\n.yarn/*\n!.yarn/releases/\nartifacts/\n');
  const { devDependencies, packageManager } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  put('package.json', JSON.stringify({ name: 'release-fixture', private: true, workspaces: ['packages/*', 'examples/*'],
    packageManager, devDependencies: { '@changesets/cli': devDependencies['@changesets/cli'], '@changesets/read': devDependencies['@changesets/read'] } }));
  for (const name of ['sample', 'device-runtime-cli', 'private']) {
    put(`packages/${name}/package.json`, JSON.stringify({ name: '@gaia-framework/' + name,
      version: '1.0.0', private: name === 'private',
      dependencies: name === 'private' ? { '@gaia-framework/sample': 'workspace:^' } : {}, main: 'index.js', bin: 'index.js', files: ['index.js'] }));
    put(`packages/${name}/index.js`, 'module.exports = 1;\n');
  }
  const exampleManifest = 'examples/consumer/package.json';
  put(exampleManifest, JSON.stringify({ name: 'private-example', version: '1.0.0', private: true,
    peerDependencies: { '@gaia-framework/sample': '^1.0.0' }, devDependencies: { '@gaia-framework/sample': 'workspace:*' } }));
  const committedExampleRange = (revision: string) => JSON.parse(git('show', revision + ':' + exampleManifest)).peerDependencies['@gaia-framework/sample'];
  node('.yarn/releases/yarn-4.12.0.cjs', 'install');
  const firmware = 'firmware/gaia-embedded-device-kit/src/device.h';
  put(firmware, '// initial firmware\n');
  put('.changeset/README.md', '# Package releases\n');
  put('.changeset/AGENTS.md', 'Use Changesets for public versions.\n');
  const initial = commit('Initial packages');
  git('push', 'origin', 'main', 'main:develop');
  const hotfix = 'hotfix/1.0.1';
  git('checkout', '-b', hotfix);
  put(firmware, '// hotfix firmware\n');
  const missingHotfix = commit('Hotfix with no release note');
  assert.throws(() => run(process.execPath, ['scripts/release/plan.ts'], { PR_BASE_SHA: initial }), /Add a changeset for @gaia-framework\/device-runtime-cli/);
  git('push', 'origin', hotfix);
  assert.throws(() => run(bash, ['scripts/release/prepare.sh'], { GITHUB_REF_NAME: hotfix, GITHUB_SHA: missingHotfix, MODE: 'rc' }), /Add a changeset for @gaia-framework\/device-runtime-cli/);
  git('checkout', '-b', 'simulated-main', initial);
  git('merge', '--no-ff', hotfix, '-m', 'Simulate a merged hotfix');
  assert.throws(() => run(bash, ['scripts/release/check-stable.sh'], {
    RELEASE_BRANCH: hotfix, RELEASE_BASE_SHA: 'HEAD^1', RELEASE_HEAD_SHA: missingHotfix,
  }), /Add a changeset for @gaia-framework\/device-runtime-cli/);

  git('checkout', '-b', 'platform-only', initial);
  put('docs/changes.md', 'Platform update.\n');
  const platform = commit('Document the platform update');
  git('checkout', '-b', 'platform-merge', initial);
  git('merge', '--no-ff', '--no-commit', 'platform-only');
  put('packages/sample/merge-only.js', 'module.exports = 8;\n');
  commit('Include an unreviewed package edit during merge');
  assert.throws(() => run(bash, ['scripts/release/check-stable.sh'], {
    RELEASE_BRANCH: hotfix, RELEASE_BASE_SHA: 'HEAD^1', RELEASE_HEAD_SHA: platform,
  }), /Add a changeset for @gaia-framework\/sample/);

  git('checkout', hotfix);
  put('.changeset/device-firmware.md', '---\n"@gaia-framework/device-runtime-cli": patch\n---\n\nFix the bundled firmware.\n');
  commit('Describe the firmware fix');
  assert.match(node('scripts/release/plan.ts', '--release', initial), /device-runtime-cli.*1\.0\.1/);

  const hotfixPush = git('rev-parse', 'HEAD');
  git('push', 'origin', hotfix);
  run(bash, ['scripts/release/prepare.sh'], {
    GITHUB_REF_NAME: hotfix,
    GITHUB_SHA: hotfixPush,
    MODE: 'rc',
  });

  // The run belongs to the parent of the prepared RC.
  await verifyBetaGate(hotfix, hotfixPush);

  git('checkout', '-b', 'manual-version', initial);
  const sampleManifest = 'packages/sample/package.json';
  put(sampleManifest, JSON.stringify({ ...JSON.parse(read(sampleManifest)), version: '9.0.0' }));
  put('.changeset/neutral.md', '---\n---\n');
  commit('Edit a public version with a release-neutral note');
  assert.throws(() => run(process.execPath, ['scripts/release/plan.ts'], { PR_BASE_SHA: initial }), /Leave the version of @gaia-framework\/sample to Changesets/);
  assert.throws(() => node('scripts/release/plan.ts', '--release', initial), /Leave the version of @gaia-framework\/sample to Changesets/);

  git('checkout', '-b', 'first-public-version', initial);
  const internalManifest = 'packages/private/package.json';
  put(internalManifest, JSON.stringify({ ...JSON.parse(read(internalManifest)), private: false, version: '2.0.0' }));
  put('.changeset/public.md', '---\n---\n');
  commit('Make a workspace public with an empty note');
  assert.throws(() => run(process.execPath, ['scripts/release/plan.ts'], { PR_BASE_SHA: initial }), /first release of @gaia-framework\/private/);
  put('.changeset/public.md', '---\n"@gaia-framework/private": none\n---\n\nNo bump.\n');
  commit('Propose no version change for the new public package');
  assert.throws(() => node('scripts/release/plan.ts', '--release', initial), /first release of @gaia-framework\/private/);
  put('.changeset/public.md', '---\n"@gaia-framework/private": minor\n---\n\nPublish the workspace.\n');
  commit('Set an initial version for a newly public package');
  assert.match(node('scripts/release/plan.ts', '--release', initial), /private.*2\.1\.0/);
  const publicBranch = 'release/2.0.0';
  git('switch', '-c', publicBranch);
  git('push', 'origin', publicBranch);
  const prepareFirstRelease = (mode: string) => run(bash, ['scripts/release/prepare.sh'], {
    GITHUB_REF_NAME: publicBranch, GITHUB_SHA: git('rev-parse', 'HEAD'), MODE: mode,
  });
  prepareFirstRelease('rc');
  assert.equal(JSON.parse(read('artifacts/npm/manifest.json')).packages[0].version, '2.1.0-rc.0');
  prepareFirstRelease('stable');
  node('scripts/release/publish.ts', '--dry-run', 'latest', git('rev-parse', 'HEAD'));

  git('checkout', '-b', branch, initial);
  const checkStable = () => run(bash, ['scripts/release/check-stable.sh'], { RELEASE_BRANCH: branch, RELEASE_BASE_SHA: initial });
  checkStable(); // Platform-only releases can keep every package version unchanged.
  git('push', 'origin', branch);
  writeFileSync(env.GITHUB_OUTPUT, '');
  prepare(initial, 'rc');
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8').trim(), 'container_revision=' + initial);
  checkRef('beta', 'refs/heads/' + branch, initial);
  put('packages/sample/index.js', 'module.exports = 2;\n');
  const missing = commit('Consumer change without note');
  assert.throws(() => run(process.execPath, ['scripts/release/plan.ts'], { PR_BASE_SHA: initial }), /Add a changeset/);
  git('push', 'origin', branch);
  assert.throws(() => prepare(missing, 'rc'), /Add a changeset for @gaia-framework\/sample/);
  assert.throws(() => prepare(missing, 'stable'), /Add a changeset for @gaia-framework\/sample/);
  assert.throws(checkStable, /Add a changeset for @gaia-framework\/sample/);
  note('fix', 'patch'); note('feature', 'minor');
  const proposal = commit('Describe the fix and feature');
  assert.match(run(process.execPath, ['scripts/release/plan.ts'], { PR_BASE_SHA: missing }), /1\.1\.0/);
  git('push', 'origin', branch);
  assert.throws(() => prepare(proposal, 'stable'), /Prepare a release candidate/);
  assert.equal(git('rev-parse', 'origin/' + branch), proposal);
  prepare(proposal, 'rc');
  const candidate = git('rev-parse', 'HEAD');
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), new RegExp('container_revision=' + candidate));
  checkRef('beta', 'refs/heads/' + branch, candidate);
  assert.throws(() => checkRef('beta', 'refs/heads/' + branch, proposal));
  git('tag', 'v1.1.0', candidate);
  git('push', 'origin', 'refs/tags/v1.1.0');
  assert.throws(() => checkRef('stable', 'refs/tags/v1.1.0', candidate), 'Release branch is outside main');
  git('push', 'origin', ':refs/tags/v1.1.0');
  git('tag', '-d', 'v1.1.0');
  assert.equal(committedExampleRange(candidate), '^1.1.0-rc.0');
  assert.equal(git('status', '--porcelain', '--', exampleManifest), '');
  assert.equal(git('rev-parse', '@gaia-framework/sample@1.1.0-rc.0'), candidate);
  assert.ok(existsSync(join(cwd, '.changeset/pre/feature.md')));
  assert.throws(() => run(bash, ['scripts/release/check-stable.sh'], { RELEASE_BRANCH: branch }));
  git('checkout', '--detach', proposal);
  writeFileSync(env.GITHUB_OUTPUT, '');
  prepare(proposal, 'rc'); // Replay the original event after the atomic push.
  assert.equal(git('rev-parse', 'HEAD'), candidate);
  assert.match(readFileSync(env.GITHUB_OUTPUT, 'utf8'), new RegExp('container_revision=' + candidate));
  git('checkout', branch);
  prepare(candidate, 'rc'); // No new note means no extra candidate.
  assert.equal(git('rev-parse', 'HEAD'), candidate);
  // A merged PR can add its empty note in a separate commit from the tests.
  git('checkout', '-b', 'neutral-tests');
  put(firmware, '// update firmware comment\n');
  commit('Add package tests');
  put('.changeset/neutral.md', '---\n---\n');
  commit('Mark tests release-neutral');
  git('checkout', branch);
  git('merge', '--no-ff', 'neutral-tests', '-m', 'Merge test-only PR');
  node('scripts/release/plan.ts', '--release', candidate);

  put('packages/device-runtime-cli/extra.test.js', '// another test\n');
  note('candidate-fix', 'patch');
  const uncovered = commit('A direct package edit beside a different package bump');
  git('push', 'origin', branch);
  assert.throws(() => prepare(uncovered, 'rc'), /Add a changeset for @gaia-framework\/device-runtime-cli/);
  assert.throws(() => prepare(uncovered, 'stable'), /Add a changeset for @gaia-framework\/device-runtime-cli/);
  assert.equal(git('rev-parse', 'HEAD'), uncovered);
  put('.changeset/extra-tests.md', '---\n"@gaia-framework/device-runtime-cli": none\n---\n\nTest coverage only.\n');
  commit('Acknowledge the extra package test');
  put(firmware, '// change shipped firmware after exemption\n');
  const later = commit('Another package edit after the named exemption');
  assert.throws(() => node('scripts/release/plan.ts', '--release', candidate), /Add a changeset for @gaia-framework\/device-runtime-cli/);
  git('revert', '--no-edit', later);
  const fix = git('rev-parse', 'HEAD');
  git('push', 'origin', branch);
  assert.throws(() => prepare(fix, 'stable'), /Prepare a release candidate/);
  assert.equal(git('rev-parse', 'origin/' + branch), fix);
  prepare(fix, 'rc');
  const second = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', '@gaia-framework/sample@1.1.0-rc.1'), second);
  node('scripts/release/publish.ts', '--dry-run', 'rc', second);
  assert.throws(() => node('scripts/release/publish.ts', '--dry-run', 'rc', candidate), /expected release channel and revision/);
  assert.throws(() => node('scripts/release/publish.ts', '--dry-run', 'latest', second), /expected release channel and revision/);
  git('checkout', '--detach', proposal);
  prepare(proposal, 'rc'); // Retry the first upload after a newer candidate has been prepared.
  assert.equal(git('rev-parse', 'HEAD'), candidate);
  assert.equal(JSON.parse(read('artifacts/npm/manifest.json')).packages[0].version, '1.1.0-rc.0');
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().split(/\r?\n/).at(-1), 'revision=' + candidate);
  assert.equal(git('rev-parse', 'origin/' + branch), second);
  git('checkout', branch);
  put('.yarnrc.yml', read('.yarnrc.yml') + 'enableTelemetry: false\n');
  const drift = commit('Change a package input after the candidate');
  git('push', 'origin', branch);
  assert.throws(() => prepare(drift, 'stable'), /Prepare a release candidate/);
  git('revert', '--no-edit', drift);
  put(exampleManifest, JSON.stringify({ ...JSON.parse(read(exampleManifest)), peerDependencies: {} }));
  const changedPeer = commit('Change a private consumer manifest after its RC');
  assert.throws(() => node('scripts/release/plan.ts', '--finalize', second), /Prepare a release candidate/);
  git('revert', '--no-edit', changedPeer);
  put('docs/rc.md', 'Validated the latest candidate.\n');
  const ready = commit('Document the tested candidate');
  git('push', 'origin', branch);

  // A push without a new package bump publishes its own revision.
  await verifyBetaGate(branch, ready);

  run(bash, ['scripts/release/check-stable.sh'], { RELEASE_BRANCH: branch });
  const finalized = git('rev-parse', 'HEAD');
  assert.equal(committedExampleRange(finalized), '^1.1.0');
  assert.equal(git('status', '--porcelain', '--', exampleManifest), '');

  git('switch', '-c', 'source-promotion', finalized);
  note('next-patch', 'patch');
  const promoted = commit('Propose the next patch on develop');
  git('switch', '-c', 'source-merge', initial);
  git('merge', '--no-ff', promoted, '-m', 'Promote develop to main');
  const promotion = {
    SAME_REPO: 'true', BASE_BRANCH: 'main', RELEASE_BRANCH: 'develop',
    RELEASE_HEAD_SHA: promoted, PR_BASE_SHA: initial,
  };
  const planPromotion = (overrides: Record<string, string> = {}) =>
    run(process.execPath, ['scripts/release/plan.ts'], { ...promotion, ...overrides });

  assert.match(planPromotion(), /sample.*1\.1\.1/);
  assert.throws(() => planPromotion({ SAME_REPO: 'false' }), /Leave the version/);
  assert.throws(() => planPromotion({ RELEASE_BRANCH: 'feature/update' }), /Leave the version/);
  put(sampleManifest, JSON.stringify({ ...JSON.parse(read(sampleManifest)), description: 'Metadata after the release merge' }));
  const metadata = commit('Update package metadata after merging the release');
  assert.match(planPromotion({ RELEASE_HEAD_SHA: metadata }), /sample.*1\.1\.1/);
  put('packages/sample/merge-only.js', 'module.exports = 9;\n');
  commit('Change the package during promotion');
  assert.throws(() => planPromotion(), /Leave the version/);
  git('switch', 'source-promotion');
  const sampleChangelog = 'packages/sample/CHANGELOG.md';
  put(sampleManifest, JSON.stringify({ ...JSON.parse(read(sampleManifest)), version: '1.2.0' }));
  put(sampleChangelog, '## 1.2.0\n\n### Minor Changes\n\n- Add the new feature.\n\n' + read(sampleChangelog));
  const secondRelease = commit('Record the next stable release');
  assert.match(planPromotion({ RELEASE_HEAD_SHA: secondRelease }), /sample.*1\.2\.1/);
  put(sampleManifest, JSON.stringify({ ...JSON.parse(read(sampleManifest)), version: '1.1.0' }));
  const rollback = commit('Restore only the earlier manifest version on develop');
  assert.throws(() => planPromotion({ RELEASE_HEAD_SHA: rollback }), /version change and its changelog entry/);
  put(sampleManifest, JSON.stringify({ ...JSON.parse(read(sampleManifest)), version: '9.0.0' }));
  const manualBump = commit('Change only the manifest version on develop');
  assert.throws(() => planPromotion({ RELEASE_HEAD_SHA: manualBump }), /version change and its changelog entry/);
  put(sampleChangelog, '## 9.0.0\n\nUnrelated changelog edit.\n\n' + read(sampleChangelog));
  const lateChangelog = commit('Add the missing heading after the manual version change');
  assert.throws(() => planPromotion({ RELEASE_HEAD_SHA: lateChangelog }), /version change and its changelog entry/);
  put(sampleManifest, JSON.stringify({ ...JSON.parse(read(sampleManifest)), version: '0.9.0' }));
  const downgrade = commit('Attempt to roll back a finalized package version');
  assert.throws(() => planPromotion({ RELEASE_HEAD_SHA: downgrade }), /must be newer/);
  git('switch', branch);

  const claimTag = (tag: string) => run(bash, ['scripts/release/tag-stable.sh', tag, git('rev-parse', 'HEAD')]);
  claimTag('v1.1.0');
  claimTag('v1.1.0'); // Retry against the same lightweight tag.
  git('tag', '-a', 'v1.1.1', '-m', 'An annotated tag at the same commit');
  git('push', 'origin', 'refs/tags/v1.1.1');
  claimTag('v1.1.1');
  const checkMerge = () => run(bash, ['scripts/release/check-stable.sh'], {
    RELEASE_BRANCH: branch, RELEASE_BASE_SHA: 'HEAD^1', RELEASE_HEAD_SHA: finalized, MERGE_SHA: git('rev-parse', 'HEAD'),
  });
  git('checkout', '-b', 'concurrent-main', initial);
  git('update-ref', '-d', 'refs/tags/v1.1.0'); // Simulate a checkout made before the remote tag was created.
  assert.throws(() => claimTag('v1.1.0'), /already belongs to another commit/);
  assert.equal(git('ls-remote', '--refs', 'origin', 'refs/tags/v1.1.0').split(/\s+/)[0], finalized);
  put('docs/platform.md', 'Platform-only change.\n');
  commit('Update docs on main');
  git('checkout', '-b', 'squashed-release');
  git('merge', '--squash', branch);
  commit('Squash the finalized release');
  assert.throws(checkMerge, /require a merge commit/);
  git('checkout', '-b', 'docs-merge', 'concurrent-main');
  git('merge', '--no-ff', branch, '-m', 'Merge the finalized release');
  checkMerge();
  git('checkout', '-b', 'competing-release', 'concurrent-main');
  git('checkout', finalized, '--', 'packages/sample/package.json');
  commit('Release the same package version independently on main');
  git('merge', '--no-ff', branch, '-m', 'Merge without changing the finalized tree');
  assert.throws(checkMerge, /Package inputs changed on main/);
  for (const mainVersion of ['1.0.1', '1.1.0', '1.2.0']) {
    const main = 'incorporated-main-' + mainVersion;
    git('checkout', '-b', main, initial);
    put(sampleManifest, JSON.stringify({ ...JSON.parse(read(sampleManifest)), version: mainVersion }));
    commit('Ship another stable version on main');
    const integrated = 'incorporated-release-' + mainVersion;
    git('checkout', '-b', integrated, ready);
    git('merge', '--no-ff', '-s', 'ours', main, '-m', 'Incorporate the hotfix and retain the candidate');
    git('cherry-pick', finalized); // Same bot-authored finalization, with the hotfix now in its ancestry.
    const integratedHead = git('rev-parse', 'HEAD');
    git('checkout', main);
    git('merge', '--no-ff', integrated, '-m', 'Merge the stable release');
    const verify = () => run(bash, ['scripts/release/check-stable.sh'], {
      RELEASE_BRANCH: branch, RELEASE_BASE_SHA: 'HEAD^1', RELEASE_HEAD_SHA: integratedHead, MERGE_SHA: git('rev-parse', 'HEAD'),
    });
    if (mainVersion === '1.0.1') verify();
    else assert.throws(verify, /must be newer than .* on main/);
  }
  git('checkout', 'concurrent-main');
  put('packages/sample/main-only.js', 'module.exports = 8;\n');
  commit('Change package inputs independently on main');
  git('merge', '--no-ff', branch, '-m', 'Merge with divergent package inputs');
  assert.throws(checkMerge, /changed after finalization/);
  git('checkout', branch);
  assert.equal(git('ls-tree', '--name-only', 'HEAD:.changeset'), 'AGENTS.md\nREADME.md\nconfig.json');
  assert.match(read('packages/sample/CHANGELOG.md'), /feature/);
  node('scripts/release/packages.ts', initial, 'latest');
  const manifest = JSON.parse(read('artifacts/npm/manifest.json'));
  assert.deepEqual(manifest.packages.map((p: {name: string; version: string}) => [p.name, p.version]), [['@gaia-framework/sample', '1.1.0']]);
  assert.ok(!existsSync(join(cwd, 'artifacts/npm/sample-1.1.0-rc.1.tgz')));
  assert.throws(() => run(process.execPath, ['scripts/release/publish.ts', '--publish'], { PUBLISH_TO_NPM: 'false', REPOSITORY_PRIVATE: 'false' }), /publishing is disabled/);
  assert.throws(() => run(process.execPath, ['scripts/release/publish.ts', '--publish'], { PUBLISH_TO_NPM: 'true', REPOSITORY_PRIVATE: '' }), /REPOSITORY_PRIVATE must be true or false/);
  node('scripts/release/publish.ts', '--dry-run');
  put(firmware, '// firmware changed after stable finalization\n');
  commit('Late change without a package bump');
  assert.throws(() => run(bash, ['scripts/release/check-stable.sh'], { RELEASE_BRANCH: branch }), /changed after finalization/);
  git('revert', '--no-edit', 'HEAD');
  put('packages/sample/index.js', 'module.exports = 3;\n');
  commit('Late workspace change');
  assert.throws(checkStable, /changed after finalization/);
  const previouslyPrivate = 'packages/private/package.json';
  put(previouslyPrivate, JSON.stringify({ ...JSON.parse(read(previouslyPrivate)), private: false }));
  node('scripts/release/packages.ts', initial, 'latest');
  const newlyPublic = JSON.parse(read('artifacts/npm/manifest.json'));
  assert.deepEqual(newlyPublic.packages.map((pkg: {name: string}) => pkg.name), ['@gaia-framework/sample', '@gaia-framework/private']);
  const [sample, other] = newlyPublic.packages;
  cpSync(join(cwd, 'artifacts/npm', other.filename), join(cwd, 'artifacts/npm', sample.filename));
  sample.integrity = other.integrity;
  put('artifacts/npm/manifest.json', JSON.stringify(newlyPublic));
  assert.throws(() => node('scripts/release/publish.ts', '--dry-run'), /Incorrect packed identity/);
  put('artifacts/npm/' + manifest.packages[0].filename, 'corrupt');
  assert.throws(() => node('scripts/release/publish.ts', '--dry-run'), /checksum mismatch/);
});
