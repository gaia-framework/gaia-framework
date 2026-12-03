import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('GitVersion authorizes release and hotfix writes only for matching branch and merge versions', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'gaia-platform-version-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const output = join(cwd, 'outputs');
  const env = { ...process.env, GITHUB_OUTPUT: output, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'gitconfig') };
  const run = (cmd: string, args: string[], directory = cwd) => execFileSync(cmd, args, { cwd: directory, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args: string[]) => run('git', args);
  const verify = (...args: string[]) => run(process.execPath, [join(import.meta.dirname, 'platform-version.ts'), ...args]);
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Release test');
  copyFileSync(new URL('../../GitVersion.yml', import.meta.url), join(cwd, 'GitVersion.yml'));
  git('add', 'GitVersion.yml');
  git('commit', '-m', 'Initial platform');
  git('tag', 'v1.0.0');
  git('switch', '-c', 'develop');
  git('commit', '--allow-empty', '-m', 'Develop');
  for (const [branch, base, version] of [['release/1.1.0', 'develop', '1.1.0'], ['hotfix/1.1.1', 'main', '1.1.1']]) {
    git('switch', '-c', branch, base);
    writeFileSync(join(cwd, 'feature'), version);
    git('add', 'feature');
    git('commit', '-m', 'Prepare ' + version);
    const head = git('rev-parse', 'HEAD');
    assert.match(verify(branch, head), /-beta\./);
    assert.throws(() => verify(branch.split('/')[0] + '/9.0.0', head), /but GitVersion calculated/);
    git('switch', 'main');
    git('merge', '--no-ff', branch, '-m', 'Merge pull request #1 from upstream/' + branch);
    const merge = git('rev-parse', 'HEAD');
    // The PR job ends on the reviewed head. The release job starts in a separate checkout at the merge.
    const checkout = join(cwd, 'checkout-' + version);
    git('clone', '--no-checkout', '--no-local', cwd, checkout);
    const verifyInCheckout = (...args: string[]) => run(process.execPath, [join(import.meta.dirname, 'platform-version.ts'), ...args], checkout);
    run('git', ['switch', '--detach', head], checkout);
    assert.match(verifyInCheckout(branch, head), /-beta\./);
    run('git', ['switch', '--detach', merge], checkout);
    assert.match(verifyInCheckout(branch, head, merge), /Verified stable platform version/);
    assert.match(verify(branch, head, merge), /Verified stable platform version/);
    assert.equal(git('rev-parse', 'HEAD'), merge);
    verify('main', merge);
    assert.ok(readFileSync(output, 'utf8').includes('semVer=' + version + '\n'));
    git('tag', 'v' + version);
    verify(branch, head, merge); // An identical release retry after tagging.
  }
  git('switch', '-c', 'release/1.2.0', 'main');
  git('commit', '--allow-empty', '-m', 'Prepare next release');
  const head = git('rev-parse', 'HEAD');
  git('switch', 'main');
  git('merge', '--no-ff', 'release/1.2.0', '-m', 'Merge pull request #3 from upstream/release/2.0.0');
  assert.throws(() => verify('release/1.2.0', head, git('rev-parse', 'HEAD')), /must exactly match GitVersion/);
  assert.equal(git('tag', '--list', 'v2.0.0'), '');
});
