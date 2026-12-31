import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fingerprint, folderTargets } from './folderTargets.ts';
import { hostExecutable } from '../../../packages/action-executor-core/src/runtime/HostExecutable.ts';

const [action, config, id, source, branch, user, test, ...extra] = process.argv.slice(2);

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function sensitivePath(path: string) {
  const parts = path.toLowerCase().split('/');
  return parts.some((part, index) => {
    if (['.env', '.netrc', '.npmrc', '.ssh', 'id_rsa'].includes(part)) return true;
    if (/^.+\.(key|pem|pfx|p12)$/.test(part)) return true;
    if (!part.startsWith('.env.')) return false;
    return index !== parts.length - 1 || !/^\.env\.(?:.+\.)?(example|sample)$/.test(part);
  });
}

function checkEntries(entries: string[]) {
  let size = 0;
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const [mode, , , bytes] = entry.slice(0, tab).trim().split(/\s+/);
    check(['100644', '100755'].includes(mode), 'Use a repository without links or submodules.');
    check(!sensitivePath(entry.slice(tab + 1)), 'A tracked path may contain credentials. Review it before granting access.');
    size += Number(bytes) + 100;
  }
  check(
    entries.length && entries.length <= 5000 && size < 24 * 1024 * 1024,
    'Choose a smaller, non-empty repository.',
  );
}

function readPolicy() {
  check(
    config && id && ['grant', 'link', 'revoke', 'list', 'link-folder', 'unlink-folder'].includes(action),
    'Use grant CONFIG ID REPO BRANCH USER CHECK, link CONFIG ID AGENT_CONFIG HANDLE USER DEVICE_ID LABEL, revoke CONFIG ID, or list CONFIG all.',
  );
  const path = resolve(config);
  check(lstatSync(path).isFile(), 'Expected a regular administrator-owned configuration file.');
  const initial = readFileSync(path, 'utf8');
  type Target = { id: string; name: string; branch: string; [field: string]: unknown };
  const policy: { enabled: boolean; targets: Target[] } = JSON.parse(initial);
  check(
    policy.enabled === true && Array.isArray(policy.targets),
    'Expected an enabled local Code configuration.',
  );
  return { path, initial, policy };
}

function main() {
  const { path, initial, policy } = readPolicy();
  if (action === 'list') {
    for (const target of policy.targets) console.log(target.id, target.name, target.branch);
    return;
  }
  check(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id), 'Use a short lower-case repository identifier.');
  const exists = policy.targets.some((t) => t.id === id);
  if (action === 'link-folder' || action === 'unlink-folder') {
    const result = folderTargets(policy.targets, action, process.argv.slice(4));
    if (!result.apply) {
      console.log('No configuration written. Use --apply after reviewing the proposed changes.');
      return;
    }
    policy.targets = result.targets;
  } else if (action === 'revoke') {
    check(exists && !source, 'Expected exactly one existing target identifier.');
    policy.targets = policy.targets.filter((t) => t.id !== id);
  } else if (action === 'link') {
    const [deviceId, label] = [test, extra[0]];
    check(
      !exists && source && branch && user && deviceId && label?.trim() && extra.length === 1,
      'Expected a new target and an existing device grant.',
    );
    const file = resolve(source);
    check(lstatSync(file).isFile(), 'Select a local agent grant file.');
    const { grants } = JSON.parse(readFileSync(file, 'utf8'));
    check(grants && Object.hasOwn(grants, branch), 'Grant not found on this agent.');
    const grant = grants[branch];
    check(
      grant.revision &&
        grant.branch &&
        grant.repository &&
        lstatSync(grant.keyFile).isFile() &&
        lstatSync(grant.keyFile).size === 32,
      'Invalid grant. Re-create it on the host.',
    );
    policy.targets.push({
      id,
      name: basename(grant.repository),
      repositoryPathHash: fingerprint(realpathSync(grant.repository)),
      users: [user],
      branch: grant.branch,
      test: grant.check ?? '',
      interactive: true,
      local: { deviceId, handle: branch, keyFile: grant.keyFile, revision: grant.revision, label },
    });
  } else {
    check(!exists, 'Choose a new identifier. Existing grants cannot be overwritten.');
    check(
      source && user?.trim() && test?.trim() && test.length <= 2048 && !extra.length,
      'Specify repository, branch, GAIA user and one quoted test command.',
    );
    check(/^[a-zA-Z0-9][\w./-]*$/.test(branch), 'Use a local branch name.');
    const repo = realpathSync(source);
    const executable = hostExecutable('git', repo);
    const git = (...args: string[]) =>
      execFileSync(executable, ['-c', 'core.fsmonitor=false', '-C', repo, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    check(realpathSync(git('rev-parse', '--show-toplevel').trim()) === repo, 'Select the repository root.');
    git('check-ref-format', 'refs/heads/' + branch);
    const ref = 'refs/heads/' + branch;
    const head = git('rev-parse', '--verify', ref + '^{commit}').trim();
    const entries = git('ls-tree', '-r', '--long', '-z', head).split('\0').filter(Boolean);
    checkEntries(entries);
    policy.targets.push({
      id,
      name: basename(repo),
      source: repo,
      branch,
      users: [user],
      test,
      interactive: true,
      shell: true,
    });
  }
  // Write a complete replacement beside the original. Do not edit jobs or repositories.
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(policy, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  try {
    check(initial === readFileSync(path, 'utf8'), 'Configuration changed. Review it and retry.');
    renameSync(tmp, path);
  } catch (e) {
    unlinkSync(tmp);
    throw e;
  }
  const resultLabel = () => {
    if (action === 'link-folder') return 'Linked the approved repositories. Publication stays off for new targets.';
    if (action === 'unlink-folder') return 'Unlinked the folder. Session data was retained.';
    if (action === 'link') return 'Linked a host-approved Local Agent worktree.';
    if (action === 'grant') return 'Granted a local checkout without a push destination.';
    return 'Revoked the grant. Retained session data was not deleted.';
  };

  console.log(resultLabel());
}

try {
  main();
} catch (e) {
  console.error(
    !(e instanceof Error) || 'code' in e || 'status' in e
      ? 'Check the configuration, repository root and local branch.'
      : e.message,
  );
  process.exitCode = 1;
}
