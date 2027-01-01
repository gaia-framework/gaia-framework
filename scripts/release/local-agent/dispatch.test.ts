import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const repo = 'gaia-framework/gaia-framework';
const tag = 'v1.20.0';
const revision = '4'.repeat(40);

test('dispatch tracks the actual run and propagates failure or a mismatched revision', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gaia-dispatch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(import.meta.dirname, 'dispatch.sh'), join(dir, 'dispatch.sh'));
  const script = String.raw`
    gh() {
      case "$*" in
        "api repos/$GH_REPO/commits/refs/tags/$TAG --jq .sha") echo "$REMOTE";;
        *"actions/workflows/local-agent-installers.yml/dispatches -f ref=$TAG -f inputs[publish]=true -f inputs[revision]=$REVISION --jq .workflow_run_id") echo 643;;
        "api repos/$GH_REPO/actions/runs/643 "*)
          printf '%s\tworkflow_dispatch\tcompleted\t%s\n' "$HEAD_SHA" "$RESULT";;
        *) exit 101;;
      esac
    }
    source dispatch.sh`;
  const run = (extra = {}) => spawnSync(bash, ['-c', script], { cwd: dir, encoding: 'utf8',
    env: { ...process.env, GH_REPO: repo, TAG: tag, REVISION: revision, REMOTE: revision, HEAD_SHA: revision,
      RESULT: 'success', GITHUB_STEP_SUMMARY: 'summary.md', ...extra }, timeout: 5000 });
  const success = run();
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /actions\/runs\/643/);
  for (const invalid of [{ HEAD_SHA: 'different' }, { REMOTE: 'other' }, { GH_REPO: 'test/fork' },
    { TAG: 'v1.0.0-rc.1' }, { RESULT: 'cancelled' }, { RESULT: 'failure' }]) {
    assert.equal(run(invalid).status, 1);
  }
});

test('only the current stable tag on main passes the pre-signing check', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gaia-agent-tag-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Installer rehearsal');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'tag.gpgSign', 'false');
  git('commit', '--quiet', '--allow-empty', '-m', 'stable');
  git('tag', tag);
  git('remote', 'add', 'origin', '.');
  const sha = git('rev-parse', 'HEAD');
  cpSync(join(import.meta.dirname, '..', 'check-container-ref.sh'), join(dir, 'scripts/release/check-container-ref.sh'));
  cpSync(join(import.meta.dirname, 'check-tag.sh'), join(dir, 'check-tag.sh'));
  const check = (extra = {}) => spawnSync(bash, ['-c', 'gh() { echo "$RELEASE_TAG"; }; source check-tag.sh "$EXPECTED"'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_REF: 'refs/tags/' + tag, GITHUB_REF_NAME: tag, GITHUB_SHA: sha, EXPECTED: sha, RELEASE_TAG: tag, ...extra },
  });
  const ok = check();
  assert.equal(ok.status, 0, ok.stderr);
  for (const invalid of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REF: 'refs/heads/main' },
    { EXPECTED: revision }, { RELEASE_TAG: '' }, { GITHUB_REPOSITORY: 'test/fork' }]) {
    assert.notEqual(check(invalid).status, 0);
  }
  git('checkout', '-q', '-b', 'unmerged');
  git('commit', '--quiet', '--allow-empty', '-m', 'unreleased');
  git('tag', '-f', tag);
  const next = git('rev-parse', 'HEAD');
  assert.notEqual(check({ GITHUB_SHA: next, EXPECTED: next }).status, 0);
});
