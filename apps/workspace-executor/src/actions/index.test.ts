import assert from 'node:assert/strict';
import { mkdtemp, realpath } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { managedGitEnvironment } from '../utils/ManagedGitCommand.js';
import type { ActionContext, ActionResponse } from '@gaia-framework/action-executor-core';
import {
  buildGitCloneArgs,
  buildGitPushArgs,
  composeCommitMessage,
  createGitActions,
} from './index.js';
import type { GitExecFile } from '../utils/index.js';
import { managedGitCommitAction } from '../isolated/workload/git/ManagedGitCommitAction.js';
import { ISOLATED_GIT_COMMIT_ACTION, ISOLATED_GIT_COMMIT_UNKNOWN } from '../isolated/protocol/ManagedGitCommit.js';

test('buildGitCloneArgs keeps branch and repository values as separate arguments', () => {
  const args = buildGitCloneArgs(
    'https://github.com/owner/repository.git',
    'feature/test; touch injected',
    'secret-token',
  );

  assert.deepEqual(args.slice(args.indexOf('clone')), [
    'clone',
    '--branch',
    'feature/test; touch injected',
    '--',
    'https://github.com/owner/repository.git',
    '.',
  ]);
  assert.ok(args.includes('--config-env=http.https://github.com/owner/repository.git.extraheader=GAIA_MANAGED_GIT_AUTH_HEADER'));
  assert.doesNotMatch(JSON.stringify(args), /secret-token|AUTHORIZATION/);
});

test('buildGitPushArgs keeps repository and ref values as separate arguments', () => {
  const args = buildGitPushArgs(
    'https://github.com/owner/repository.git',
    'main && touch injected',
    'secret-token',
  );

  assert.deepEqual(args.slice(args.indexOf('push')), [
    'push',
    '--',
    'https://github.com/owner/repository.git',
    'main && touch injected',
  ]);
  assert.doesNotMatch(JSON.stringify(args), /secret-token|AUTHORIZATION/);
});

test('gitConfig permits bounded settings only in the explicitly bound local config', async t => {
  const f = await gitFixture(t);
  await createGitActions(f.execute()).gitConfig({ key: 'core.autocrlf', value: 'input', cwd: 'repo' }, createContext(f.responses, f.root));
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.equal(f.run(['config', '--local', '--get', 'core.autocrlf']), 'input');
  const mutation = f.calls.find(call => call.args.includes('config') && call.args.includes('--local'));
  assert.ok(mutation);
  assert.ok(mutation.args.includes(`--git-dir=${path.join(f.directory, '.git')}`));
  assert.ok(mutation.args.includes(`--work-tree=${f.directory}`));
  assert.deepEqual(mutation.args.slice(mutation.args.indexOf('config')), ['config', '--local', '--', 'core.autocrlf', 'input']);
  assert.ok(f.calls.filter(call => call.args.includes('--git-path')).length >= 2);
  assert.ok(f.calls.every(call => !call.credential));
});

test('gitConfig rejects identity and command-bearing configuration', async () => {
  const responses: ActionResponse[] = [];
  const execute: GitExecFile = () => assert.fail('Git must not run for rejected configuration');
  const actions = createGitActions(execute);

  await actions.gitConfig({ key: 'user.name', value: 'gaia; touch injected' }, createContext(responses));

  assert.equal(responses[0]?.success, false);
  assert.match(responses[0]?.error ?? '', /not permitted/);
});

test('composeCommitMessage appends one authoritative provenance block', () => {
  const message = composeCommitMessage('Implement the feature', commitPolicy());
  assert.equal(message, [
    'Implement the feature',
    '',
    'Co-authored-by: example-user <7+example-user@users.noreply.github.com>',
    'GAIA-Run-Id: native-run-1',
    'GAIA-Run-URL: https://chat.example.com/conversations/conversation-1',
    '',
  ].join('\n'));
});

test('gitCommit uses authoritative identities and a restrictive temporary message file', async t => {
  const f = await gitFixture(t);
  writeFileSync(path.join(f.directory, 'change.txt'), 'Actual isolated staged change\n');
  f.run(['add', '--', 'change.txt']);
  let messageFile = '';
  let committedMessage = '';
  const execute = f.execute(undefined, (call, options) => {
    if (!call.args.includes('commit')) return;
    assert.ok(call.args.includes(`--git-dir=${path.join(f.directory, '.git')}`));
    assert.ok(call.args.includes(`--work-tree=${f.directory}`));
    assert.equal(options.env?.GIT_AUTHOR_NAME, commitPolicy().author.name);
    assert.equal(options.env?.GIT_AUTHOR_EMAIL, commitPolicy().author.email);
    assert.equal(options.env?.GIT_COMMITTER_NAME, commitPolicy().committer.name);
    assert.equal(options.env?.GIT_COMMITTER_EMAIL, commitPolicy().committer.email);
    assert.equal(options.env?.GAIA_MANAGED_GIT_AUTH_HEADER, undefined);
    messageFile = call.args[call.args.indexOf('--file') + 1];
    committedMessage = readFileSync(messageFile, 'utf8');
    if (process.platform !== 'win32') assert.equal(statSync(messageFile).mode & 0o777, 0o600);
    writeFileSync(path.join(f.root, 'retained-commit-message.txt'), committedMessage, { flag: 'wx' });
  });
  const events: string[] = [];
  await fakeBackend(() => createGitActions(execute).gitCommit({
    repoUrl: repositoryUrl, cwd: 'repo', message: 'Implement the feature',
  }, createContext(f.responses, f.root)), events);
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.deepEqual(events, ['policy']);
  assert.equal(committedMessage, composeCommitMessage('Implement the feature', commitPolicy()));
  assert.equal(f.run(['show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce', 'HEAD']), [
    commitPolicy().author.name, commitPolicy().author.email, commitPolicy().committer.name, commitPolicy().committer.email,
  ].join('\0'));
  assert.ok(messageFile);
  assert.equal(existsSync(messageFile), false);
  assert.equal(existsSync(path.dirname(messageFile)), false);
});

test('isolated managed commit reuses local worktree/remote checks and authoritative formatting without backend or Git transport credentials', async t => {
  const f = await gitFixture(t), originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('Workload must never resolve backend or provider authority');
  try {
    writeFileSync(path.join(f.directory, 'isolated.txt'), 'Local isolated change\n'); f.run(['add', '--', 'isolated.txt']);
    const context = createContext(f.responses, f.root);
    await managedGitCommitAction(f.execute(undefined, (_call, options) => {
      for (const key of ['GAIA_RUN_TOKEN', 'GAIA_MANAGED_GIT_AUTH_HEADER', 'AZURE_CLIENT_SECRET']) assert.equal(options.env?.[key], undefined);
    }))({ version: 1, request: { repoUrl: repositoryUrl, cwd: 'repo', message: 'Local isolated change' }, policy: commitPolicy() },
    { ...context, action: ISOLATED_GIT_COMMIT_ACTION, env: { ...context.env, runToken: undefined, backendHttpUrl: undefined } });
    assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
    assert.equal(f.responses[0]?.action, ISOLATED_GIT_COMMIT_ACTION);
    assert.equal(f.run(['show', '-s', '--format=%B', 'HEAD']), composeCommitMessage('Local isolated change', commitPolicy()).trimEnd());
    assert.ok(f.calls.every(call => !call.credential));
    assert.ok(f.calls.some(call => call.args.includes('commit') && call.args.includes('protocol.allow=never')));
    assert.equal(f.calls.some(call => call.args.some(value => ['fetch', 'push', 'clone', 'pull'].includes(value))), false);
  } finally { globalThis.fetch = originalFetch; }
});

test('isolated managed commit preserves exact managed trailers despite hostile repository cleanup and signing config', async t => {
  const f = await gitFixture(t);
  writeFileSync(path.join(f.directory, 'managed-cleanup.txt'), 'Staged before managed commit\n');
  f.run(['add', '--', 'managed-cleanup.txt']);
  f.run(['config', '--local', 'commit.cleanup', 'strip']);
  f.run(['config', '--local', 'core.commentChar', 'G']);
  f.run(['config', '--local', 'commit.gpgSign', 'true']);
  f.run(['config', '--local', 'gpg.program', '/untrusted/managed-commit-signer']);
  f.run(['config', '--local', 'core.hooksPath', '/untrusted/managed-commit-hooks']);
  f.run(['config', '--local', 'core.fsmonitor', '/untrusted/managed-commit-monitor']);
  const message = 'Keep managed provenance\n\nGenuine caller text must remain too';
  await managedGitCommitAction(f.execute())({ version: 1,
    request: { repoUrl: repositoryUrl, cwd: 'repo', message }, policy: commitPolicy() },
  { ...createContext(f.responses, f.root), action: ISOLATED_GIT_COMMIT_ACTION });
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.equal(f.run(['show', '-s', '--format=%B', 'HEAD']), composeCommitMessage(message, commitPolicy()).trimEnd());
  const commit = f.calls.find(call => call.args.includes('commit'));
  assert.ok(commit?.args.includes('--cleanup=verbatim'));
  assert.ok(commit?.args.includes('core.hooksPath=/dev/null'));
  assert.ok(commit?.args.includes('core.fsmonitor=false'));
  assert.ok(commit?.args.includes('commit.gpgSign=false'));
});

test('isolated managed commit rejects forged policy and marks an entered mutation failure as uncertain', async t => {
  const f = await gitFixture(t), context = { ...createContext(f.responses, f.root), action: ISOLATED_GIT_COMMIT_ACTION };
  const payload = { version: 1, request: { repoUrl: repositoryUrl, cwd: 'repo', message: 'Local change' }, policy: commitPolicy() };
  await assert.rejects(managedGitCommitAction(() => assert.fail('No Git before policy validation'))({ ...payload,
    policy: { ...commitPolicy(), provenance: { ...commitPolicy().provenance, runId: 'run\nforged' } } }, context));
  const execute = f.execute();
  await managedGitCommitAction((binary, args, options, callback) => {
    if (args.includes('commit')) { callback(new Error('Synthetic interrupted local commit'), '', ''); return; }
    execute(binary, args, options, callback);
  })(payload, context);
  assert.equal(f.responses[0]?.success, false); assert.equal(f.responses[0]?.error, ISOLATED_GIT_COMMIT_UNKNOWN);
});

test('gitCommit rejects caller-supplied provenance before resolving authority', async t => {
  const f = await gitFixture(t);
  const events: string[] = [];
  await fakeBackend(() => createGitActions(() => assert.fail('Git must not run')).gitCommit({
    repoUrl: repositoryUrl, message: 'Change\n\nGAIA-Run-Id: fake',
  }, createContext(f.responses, f.root)), events);
  assert.equal(f.responses[0]?.success, false);
  assert.match(f.responses[0]?.error ?? '', /reserved provenance/);
  assert.deepEqual(events, []);
});

test('gitPush rejects a manual commit before requesting a push credential', async t => {
  const f = await gitFixture(t);
  f.run(['update-ref', 'refs/heads/main', f.bad]);
  const observation = await managedPush(f);
  assertPushRefused(f, observation);
  assert.equal(f.responses[0]?.error, 'workspace_git_commit_policy_violation');
  assert.deepEqual(observation.events, ['policy', 'credential:clone', 'advertised', 'validated']);
  assert.deepEqual(observation.validated, [f.bad]);
});

test('gitPush validates fresh advertised history before requesting and using write authority', async t => {
  const f = await gitFixture(t);
  const observation = await managedPush(f);
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.deepEqual(observation.events, ['policy', 'credential:clone', 'advertised', 'validated', 'credential:push', 'pushed']);
  assert.deepEqual(observation.validated, [f.good]);
  assert.equal(observation.pushed?.at(-1), `${f.good}:refs/heads/main`);
  assert.ok(observation.pushed?.includes(`--force-with-lease=refs/heads/main:${f.base}`));
  assert.ok(observation.pushed?.includes('--no-follow-tags'));
});

test('Git actions reject working directories outside the Workspace root', async () => {
  const responses: ActionResponse[] = [];
  await createGitActions(() => assert.fail('Git must not run')).gitCommit({
    repoUrl: 'https://github.com/owner/repository.git', cwd: '../outside', message: 'Change',
  }, createContext(responses));
  assert.equal(responses[0]?.success, false);
  assert.match(responses[0]?.error ?? '', /escapes the Workspace root/);
});

test('gitClone uses the argument-safe adapter and redacts credentials from failures', async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'gaia-workspace-executor-'));
  const responses: ActionResponse[] = [];
  const calls: Array<{ executable: string; args: readonly string[]; env?: NodeJS.ProcessEnv }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ token: 'secret-token' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const execute: GitExecFile = (executable, args, options, callback) => {
    calls.push({ executable, args, env: options.env });
    const encoded = Buffer.from('x-access-token:secret-token').toString('base64');
    const error = Object.assign(new Error(`git failed http.extraheader="AUTHORIZATION: basic ${encoded}"`), { code: 1 });
    callback(error, 'secret-token', `AUTHORIZATION: basic ${encoded}; secret-token`);
  };

  try {
    const actions = createGitActions(execute);
    await actions.gitClone(
      { repoUrl: 'https://github.com/owner/repository.git', branch: 'main; touch injected' },
      createContext(responses, rootDir),
    );

    assert.equal(calls[0]?.executable, 'git');
    assert.ok(calls[0]?.args.includes('main; touch injected'));
    assert.doesNotMatch(JSON.stringify(calls[0]?.args), /secret-token|eC1hY2Nlc3MtdG9rZW46c2VjcmV0LXRva2Vu/);
    assert.match(calls[0]?.env?.GAIA_MANAGED_GIT_AUTH_HEADER ?? '', /^AUTHORIZATION: basic /);
    assert.equal(responses[0]?.success, false);
    assert.doesNotMatch(JSON.stringify(responses), /secret-token|eC1hY2Nlc3MtdG9rZW46c2VjcmV0LXRva2Vu/);
    assert.match(responses[0]?.error ?? '', /\[REDACTED\]/);
  } finally {
    globalThis.fetch = originalFetch;
    // Retain the isolated fixture, including failures, for diagnosis.
  }
});

test('gitClone rejects a non-GitHub repository before requesting a credential', async () => {
  const responses: ActionResponse[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('Credential must not be requested');
  try {
    await createGitActions(() => assert.fail('Git must not run')).gitClone({
      repoUrl: 'https://attacker.example/owner/repository.git',
    }, createContext(responses));
    assert.equal(responses[0]?.success, false);
    assert.equal(responses[0]?.error, 'Repository URL is invalid');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('managed clone credentials remain separate for concurrent operations and success output is redacted', { timeout: 15_000 }, async t => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'gaia-workspace-git-concurrency-'));
  const responses: ActionResponse[] = [];
  const originalFetch = globalThis.fetch;
  const previousHeader = process.env.GAIA_MANAGED_GIT_AUTH_HEADER;
  let issued = 0;
  let releaseFirstCredential: (() => void) | undefined;
  const environments: NodeJS.ProcessEnv[] = [];
  const arrivals: string[] = [], completions: string[] = [];
  const pendingCompletions: Array<() => void> = [];
  globalThis.fetch = async () => {
    const token = `private-token-${++issued}`;
    if (issued !== 1) return Response.json({ token });
    return await new Promise<Response>(resolve => {
      releaseFirstCredential = () => resolve(Response.json({ token }));
    });
  };
  t.after(() => {
    releaseFirstCredential?.();
    globalThis.fetch = originalFetch;
  });
  const execute: GitExecFile = (_executable, args, options, callback) => {
    assert.doesNotMatch(JSON.stringify(args), /private-token/);
    const header = options.env!.GAIA_MANAGED_GIT_AUTH_HEADER;
    assert.ok(header);
    assert.match(header, /^AUTHORIZATION: basic /);
    const value = Buffer.from(header.slice('AUTHORIZATION: basic '.length), 'base64').toString('utf8');
    assert.match(value, /^x-access-token:private-token-[12]$/);
    const token = value.slice('x-access-token:'.length);
    environments.push(options.env!);
    arrivals.push(token);
    const release = releaseFirstCredential;
    releaseFirstCredential = undefined;
    release?.();
    pendingCompletions.push(() => {
      completions.push(token);
      callback(null, token, header);
    });
    if (pendingCompletions.length === 2) {
      for (const complete of pendingCompletions.reverse()) setImmediate(complete);
    }
  };
  try {
    const actions = createGitActions(execute);
    await Promise.all([1, 2].map(index => actions.gitClone({
      repoUrl: 'https://github.com/owner/repository.git', directory: `repo-${index}`,
    }, createContext(responses, rootDir))));
    assert.equal(environments.length, 2);
    assert.deepEqual(arrivals, ['private-token-2', 'private-token-1']);
    assert.deepEqual(completions, ['private-token-1', 'private-token-2']);
    assert.notEqual(environments[0]?.GAIA_MANAGED_GIT_AUTH_HEADER, environments[1]?.GAIA_MANAGED_GIT_AUTH_HEADER);
    assert.equal(process.env.GAIA_MANAGED_GIT_AUTH_HEADER, previousHeader);
    assert.equal(responses.length, 2);
    assert.ok(responses.every(response => response.success));
    const output = JSON.stringify(responses);
    assert.doesNotMatch(output, /private-token|eC1hY2Nlc3MtdG9rZW46/);
    for (const token of arrivals) {
      assert.equal(output.includes(token), false);
      assert.equal(output.includes(Buffer.from(`x-access-token:${token}`).toString('base64')), false);
    }
  } finally {
    releaseFirstCredential?.();
    globalThis.fetch = originalFetch;
    // Retain the isolated fixture, including failures, for diagnosis.
  }
});


test('gitConfig refuses hardlinked config and preserves the aliased bytes', async t => {
  const f = await gitFixture(t);
  const configuration = path.join(f.directory, '.git', 'config');
  const before = readFileSync(configuration, 'utf8');
  linkSync(configuration, path.join(f.root, 'config-alias'));
  await createGitActions(f.execute()).gitConfig({ key: 'core.autocrlf', value: 'input', cwd: 'repo' }, createContext(f.responses, f.root));
  assert.equal(f.responses[0]?.success, false);
  assert.match(f.responses[0]?.error ?? '', /config target is aliased/);
  assert.ok(!f.calls.some(call => call.args.includes('--local')));
  assert.equal(readFileSync(configuration, 'utf8'), before);
});

test('gitConfig refuses repository metadata outside the workspace before mutation', async t => {
  const f = await gitFixture(t);
  const external = await realpath(await mkdtemp(path.join(tmpdir(), 'gaia-git-outside-metadata-')));
  const metadata = path.join(external, 'metadata');
  renameSync(path.join(f.directory, '.git'), metadata);
  writeFileSync(path.join(f.directory, '.git'), `gitdir: ${metadata.replaceAll('\\', '/')}\n`);
  const before = readFileSync(path.join(metadata, 'config'), 'utf8');
  await createGitActions(f.execute()).gitConfig({ key: 'core.autocrlf', value: 'input', cwd: 'repo' }, createContext(f.responses, f.root));
  assert.equal(f.responses[0]?.success, false);
  assert.match(f.responses[0]?.error ?? '', /repository metadata escapes/);
  assert.equal(readFileSync(path.join(metadata, 'config'), 'utf8'), before);
  assert.ok(!f.calls.some(call => call.args.includes('--local')));
});

test('gitConfig refuses a replaced config inode between observation and mutation', async t => {
  const f = await gitFixture(t);
  const configuration = path.join(f.directory, '.git', 'config');
  let observations = 0;
  const execute = f.execute(undefined, call => {
    if (call.args.includes('--git-path') && ++observations === 2) {
      renameSync(configuration, path.join(f.root, 'original-config'));
      writeFileSync(configuration, readFileSync(path.join(f.root, 'original-config')));
    }
  });
  await createGitActions(execute).gitConfig({ key: 'core.autocrlf', value: 'input', cwd: 'repo' }, createContext(f.responses, f.root));
  assert.equal(f.responses[0]?.success, false);
  assert.match(f.responses[0]?.error ?? '', /repository binding changed/);
  assert.ok(!f.calls.some(call => call.args.includes('--local')));
});

test('a compliant HEAD cannot authorize a different noncompliant selected branch', async t => {
  const f = await gitFixture(t);
  const observation = await managedPush(f, { branch: 'other' });
  assertPushRefused(f, observation);
  assert.deepEqual(observation.validated, [f.bad]);
});

test('unsupported refspec and force syntax refuses before either credential purpose', async t => {
  for (const branch of ['other:refs/heads/main', '+other:refs/heads/main', ':refs/heads/main', 'refs/heads/*:refs/heads/*', '--all']) {
    await t.test(branch, async child => {
      const f = await gitFixture(child);
      const observation = await managedPush(f, { branch });
      assertPushRefused(f, observation);
      assert.deepEqual(observation.events, ['policy']);
    });
  }
});

test('forged local remote-tracking refs cannot exempt a bad commit', async t => {
  const f = await gitFixture(t);
  f.run(['update-ref', 'refs/heads/main', f.bad]);
  f.run(['update-ref', 'refs/remotes/origin/main', f.bad]);
  const observation = await managedPush(f);
  assertPushRefused(f, observation);
  assert.deepEqual(observation.validated, [f.bad]);
});

test('branch movement after validation cannot change the immutable pushed source', async t => {
  const f = await gitFixture(t);
  const observation = await managedPush(f, { onWrite: () => f.run(['update-ref', 'refs/heads/main', f.bad]) });
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.deepEqual(observation.validated, [f.good]);
  assert.equal(f.run(['rev-parse', 'refs/heads/main']), f.bad);
  assert.equal(observation.pushed?.at(-1), `${f.good}:refs/heads/main`);
});

test('default source ignores matching push defaults and extra workspace branches', async t => {
  const f = await gitFixture(t);
  f.run(['config', 'push.default', 'matching']);
  f.run(['config', 'push.followTags', 'true']);
  const observation = await managedPush(f, { branch: null });
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.equal(observation.pushed?.at(-1), `${f.good}:refs/heads/main`);
});

test('new branch uses the authenticated default baseline and an absent destination lease', async t => {
  const f = await gitFixture(t);
  f.run(['update-ref', 'refs/heads/feature', f.good]);
  const observation = await managedPush(f, { branch: 'feature' });
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.deepEqual(observation.validated, [f.good]);
  assert.ok(observation.pushed?.includes('--force-with-lease=refs/heads/feature:'));
});

test('an existing destination merge excludes human history advertised on another branch', async t => {
  const f = await gitFixture(t);
  const human = f.run(['commit-tree', f.tree, '-p', f.base], 'Already published human history\n', {
    GIT_AUTHOR_NAME: 'Published human', GIT_AUTHOR_EMAIL: 'human@example.invalid',
    GIT_COMMITTER_NAME: 'Published human', GIT_COMMITTER_EMAIL: 'human@example.invalid',
  });
  const merge = f.run(['commit-tree', f.tree, '-p', f.base, '-p', human],
    composeCommitMessage('Merge already published human history', commitPolicy()));
  f.run(['update-ref', 'refs/heads/main', merge]);
  f.run(['update-ref', 'refs/heads/other', human]);
  assert.equal(f.run(['show', '-s', '--format=%P', merge]), `${f.base} ${human}`);
  assert.equal(f.run(['show', '-s', '--format=%an%x00%ae', human]), 'Published human\0human@example.invalid');
  assert.doesNotMatch(f.run(['show', '-s', '--format=%B', human]), /GAIA-Run-Id:/);
  const observation = await managedPush(f, {
    advertisement: `ref: refs/heads/main\tHEAD\n${f.base}\tHEAD\n${f.base}\trefs/heads/main\n${human}\trefs/heads/other\n`,
  });
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.deepEqual(observation.validated, [merge]);
  assert.deepEqual(observation.events, ['policy', 'credential:clone', 'advertised', 'validated', 'credential:push', 'pushed']);
  assert.equal(observation.pushed?.at(-1), `${merge}:refs/heads/main`);
  assert.ok(observation.pushed?.includes(`--force-with-lease=refs/heads/main:${f.base}`));
});

test('missing advertised object refuses before metadata or write authority', async t => {
  const f = await gitFixture(t);
  const missing = 'f'.repeat(40);
  const observation = await managedPush(f, { advertisement: `${missing}\trefs/heads/main\n` });
  assertPushRefused(f, observation);
  assert.deepEqual(observation.events, ['policy', 'credential:clone', 'advertised']);
  assert.deepEqual(observation.validated, []);
  const refusal = f.calls.at(-1)!;
  assert.deepEqual(refusal.args.slice(refusal.args.indexOf('cat-file')), ['cat-file', '-e', `${missing}^{commit}`]);
});

test('unrelated advertised destination refuses before metadata or write authority', async t => {
  const f = await gitFixture(t);
  const observation = await managedPush(f, { advertisement: `${f.unrelated}\trefs/heads/main\n` });
  assertPushRefused(f, observation);
  assert.deepEqual(observation.events, ['policy', 'credential:clone', 'advertised']);
  assert.deepEqual(observation.validated, []);
  const refusal = f.calls.at(-1)!;
  assert.deepEqual(refusal.args.slice(refusal.args.indexOf('merge-base')),
    ['merge-base', '--is-ancestor', f.unrelated, f.good]);
});

test('authenticated empty remote cannot exempt preexisting manual ancestry', async t => {
  const f = await gitFixture(t);
  const observation = await managedPush(f, { advertisement: '' });
  assertPushRefused(f, observation);
  assert.deepEqual(observation.events, ['policy', 'credential:clone', 'advertised', 'validated']);
  assert.deepEqual(observation.validated, [f.base]);
  assert.equal(f.responses[0]?.error, 'workspace_git_commit_policy_violation');
});

test('replacement refs cannot substitute compliant metadata for a bad object', async t => {
  const f = await gitFixture(t);
  f.run(['update-ref', `refs/replace/${f.bad}`, f.good]);
  f.run(['update-ref', 'refs/heads/main', f.bad]);
  const observation = await managedPush(f);
  assertPushRefused(f, observation);
  assert.deepEqual(observation.events, ['policy']);
});

test('unsupported graph files refuse before either credential purpose', async t => {
  for (const marker of ['shallow', 'commondir', 'info/grafts', 'objects/info/alternates', 'objects/info/http-alternates']) {
    await t.test(marker, async child => {
      const f = await gitFixture(child);
      const target = path.join(f.directory, '.git', marker);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, '');
      const observation = await managedPush(f);
      assertPushRefused(f, observation);
      assert.ok(observation.events.every(event => event === 'policy'));
    });
  }
});

test('detached default source refuses instead of choosing an implicit branch', async t => {
  const f = await gitFixture(t);
  f.run(['update-ref', '--no-deref', 'HEAD', f.good]);
  const observation = await managedPush(f, { branch: null });
  assertPushRefused(f, observation);
  assert.deepEqual(observation.events, ['policy']);
});

test('authenticated empty remote accepts a completely compliant initial history', async t => {
  const f = await gitFixture(t);
  const initial = f.run(['commit-tree', f.tree], composeCommitMessage('Initial compliant publication', commitPolicy()));
  f.run(['update-ref', 'refs/heads/main', initial]);
  const observation = await managedPush(f, { advertisement: '' });
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.deepEqual(observation.validated, [initial]);
  assert.ok(observation.pushed?.includes('--force-with-lease=refs/heads/main:'));
});

test('unknown or duplicate fresh advertisements cannot authorize a push', async t => {
  for (const advertisement of ['bad data\n', `${'a'.repeat(40)}\trefs/heads/main\n${'b'.repeat(40)}\trefs/heads/main\n`, 'ref: refs/heads/main\tHEAD\n']) {
    await t.test(JSON.stringify(advertisement), async child => {
      const f = await gitFixture(child);
      const observation = await managedPush(f, { advertisement });
      assertPushRefused(f, observation);
      assert.deepEqual(observation.validated, []);
      assert.deepEqual(observation.events, ['policy', 'credential:clone', 'advertised']);
    });
  }
});

test('workspace CA, proxy, header, include and hook settings never reach credential transport', async t => {
  const f = await gitFixture(t);
  for (const [key, value] of [
    ['http.sslCAInfo', '/untrusted/ca.pem'], ['http.proxy', 'http://attacker.invalid:1234'],
    [`http.${repositoryUrl}.extraHeader`, 'UNTRUSTED: header'], ['credential.helper', '!capture-fake-token'],
    ['core.hooksPath', '/untrusted/hooks'], ['core.fsmonitor', '/untrusted/monitor'],
  ]) f.run(['config', key, value]);
  writeFileSync(path.join(f.directory, '.git', 'included-config'), '[http]\n\tproxy = http://included.invalid\n');
  f.run(['config', 'include.path', 'included-config']);
  const before = readFileSync(path.join(f.directory, '.git', 'config'), 'utf8');
  const observation = await managedPush(f);
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
  assert.equal(observation.events.filter(event => event === 'advertised' || event === 'pushed').length, 2);
  assert.equal(readFileSync(path.join(f.directory, '.git', 'config'), 'utf8'), before);
});

test('canonical outside-directory links refuse before Git authority', async t => {
  const f = await gitFixture(t);
  const external = await realpath(await mkdtemp(path.join(tmpdir(), 'gaia-git-outside-cwd-')));
  try {
    symlinkSync(external, path.join(f.root, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('Windows denied creation of the actual directory junction fixture');
      return;
    }
    throw error;
  }
  await createGitActions(() => assert.fail('Git must not run')).gitCommit({
    repoUrl: repositoryUrl, cwd: 'outside-link', message: 'Change',
  }, createContext(f.responses, f.root));
  assert.equal(f.responses[0]?.success, false);
  assert.match(f.responses[0]?.error ?? '', /escapes the Workspace root/);
});

test('credential-bearing clone uses a private empty template and absolute destination', async t => {
  const f = await gitFixture(t);
  f.run(['config', 'http.proxy', 'http://attacker.invalid:1234']);
  f.run(['config', 'http.sslCAInfo', '/untrusted/ca.pem']);
  const events: string[] = [];
  const execute: GitExecFile = (_executable, args, options, callback) => {
    assert.ok(args.includes('clone'));
    assert.equal(args.at(-1), path.join(f.root, 'clone-target'));
    assert.notEqual(options.cwd, f.root);
    assert.notEqual(options.cwd, args.at(-1));
    const template = args.find(argument => argument.startsWith('--template='))?.slice('--template='.length);
    assert.ok(template);
    assert.equal(statSync(template).isDirectory(), true);
    assert.deepEqual(readdirSync(template), []);
    assert.equal(options.env?.GIT_CONFIG_GLOBAL, '/dev/null');
    assert.equal(options.env?.GIT_CONFIG_NOSYSTEM, '1');
    assert.ok(options.env?.GAIA_MANAGED_GIT_AUTH_HEADER);
    assert.doesNotMatch(JSON.stringify(args), /fake-clone-token|AUTHORIZATION/);
    const localConfiguration = execFileSync('git', ['config', '--list'], {
      cwd: options.cwd, env: managedGitEnvironment(undefined), encoding: 'utf8', timeout: 15_000,
    });
    assert.doesNotMatch(localConfiguration, /attacker|untrusted|sslca|proxy/i);
    cpSync(options.cwd, path.join(f.root, 'retained-clone-private-context'), { recursive: true, force: false, errorOnExist: true });
    callback(null, 'OFFLINE_INTERCEPTED_SUCCESS\n', '');
  };
  await fakeBackend(() => createGitActions(execute).gitClone({ repoUrl: repositoryUrl, directory: 'clone-target' }, createContext(f.responses, f.root)), events);
  assert.deepEqual(events, ['credential:clone']);
  assert.equal(f.responses[0]?.success, true, JSON.stringify(f.responses));
});

const repositoryUrl = 'https://github.com/owner/repository.git';
const bareConfiguration = '[core]\nrepositoryformatversion = 0\nbare = true\n';
type GitCall = { args: readonly string[]; cwd: string; credential: boolean };
type RemoteHandler = (args: readonly string[], options: Parameters<GitExecFile>[2]) => string;

// Retain actual isolated histories, private snapshots and observations, even on failure.
// Every credential-bearing or remote operation is intercepted BEFORE execFile.
async function gitFixture(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'gaia-managed-git-test-')));
  const directory = path.join(root, 'repo');
  mkdirSync(directory);
  const environment = {
    ...managedGitEnvironment(undefined),
    GIT_AUTHOR_NAME: commitPolicy().author.name, GIT_AUTHOR_EMAIL: commitPolicy().author.email,
    GIT_COMMITTER_NAME: commitPolicy().committer.name, GIT_COMMITTER_EMAIL: commitPolicy().committer.email,
    GIT_AUTHOR_DATE: '2026-10-25T11:00:00Z', GIT_COMMITTER_DATE: '2026-10-25T11:00:00Z',
  };
  const setup: Array<{ args: readonly string[]; stdout: string }> = [];
  const calls: GitCall[] = [];
  const responses: ActionResponse[] = [];
  const run = (args: readonly string[], input?: string, identity: NodeJS.ProcessEnv = {}): string => {
    const allowed = new Set(['init', 'remote', 'hash-object', 'commit-tree', 'update-ref', 'config', 'rev-parse', 'show', 'add']);
    assert.ok(allowed.has(args[0]), 'fixture helper allows only local Git operations');
    if (args[0] === 'remote') assert.equal(args[1], 'add');
    const stdout = execFileSync('git', [...args], {
      cwd: directory, env: { ...environment, ...identity }, input, encoding: 'utf8', timeout: 15_000, stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    setup.push({ args, stdout });
    return stdout;
  };
  run(['init', '--initial-branch=main', '.']);
  run(['remote', 'add', 'origin', repositoryUrl]);
  const tree = run(['hash-object', '-w', '-t', 'tree', '--stdin'], '');
  const base = run(['commit-tree', tree], 'Existing human history\n');
  const good = run(['commit-tree', tree, '-p', base], composeCommitMessage('Compliant change', commitPolicy()));
  const bad = run(['commit-tree', tree, '-p', base], 'Manual noncompliant change\n');
  const unrelated = run(['commit-tree', tree], 'Unrelated historical root\n');
  run(['update-ref', 'refs/heads/main', good]);
  run(['update-ref', 'refs/heads/other', bad]);
  run(['update-ref', 'refs/heads/unrelated', unrelated]);
  t.diagnostic(`Retained isolated Git fixture: ${root}`);
  t.after(() => writeFileSync(path.join(root, 'test-evidence.json'), JSON.stringify({
    test: t.name, root, directory, base, good, bad, unrelated, setup, calls, responses,
    realCredentials: false, remoteOperationsAreIntercepted: true,
  }, null, 2) + '\n', { flag: 'wx' }));
  const execute = (remote?: RemoteHandler, inspect?: (call: GitCall, options: Parameters<GitExecFile>[2]) => void): GitExecFile =>
    (_executable, args, options, callback) => {
      try {
        const credential = Boolean(options.env?.GAIA_MANAGED_GIT_AUTH_HEADER);
        const call = { args: [...args], cwd: options.cwd, credential };
        calls.push(call);
        inspect?.(call, options);
        const transport = args.includes('push') || args.includes('ls-remote')
          || args.some(argument => /^[a-z][a-z0-9+.-]*:\/\//i.test(argument));
        if (credential || transport) {
          assert.ok(credential, 'remote operation has only an isolated fake credential');
          assert.ok(remote, 'unexpected credential-bearing operation intercepted');
          callback(null, remote(args, options), '');
          return;
        }
        assertLocalCommand(args, directory);
        execFile('git', [...args], { ...options, encoding: 'utf8', timeout: 15_000 }, callback);
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)), '', '');
      }
    };

  return { root, directory, tree, base, good, bad, unrelated, run, calls, responses, execute };
}
type GitFixture = Awaited<ReturnType<typeof gitFixture>>;

function assertLocalCommand(args: readonly string[], sourceDirectory: string): void {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) {
    if (args[index] === '-c') index += 2;
    else {
      assert.match(args[index], /^(?:--no-replace-objects|--git-dir=.+|--work-tree=.+)$/);
      index++;
    }
  }
  const command = args[index];
  assert.ok(new Set(['remote', 'rev-parse', 'config', 'commit', 'for-each-ref', 'symbolic-ref',
    'check-ref-format', 'clone', 'cat-file', 'merge-base', 'rev-list', 'show', 'update-ref', 'repack', 'fsck']).has(command), 'only known local Git operations may spawn');
  assertPrivateMaterializationCommand(args, index);
  if (command === 'clone') {
    assert.ok(args.includes('--mirror') && args.includes('--no-local') && args.includes('--no-hardlinks'));
    assert.equal(args.at(-2), sourceDirectory);
    assert.ok(path.isAbsolute(args.at(-1)!));
  }
  if (command === 'remote') {
    assert.ok(args.length === index + 1 || args[index + 1] === 'get-url' && args[index + 2] === '--all',
      'remote metadata inspection must never contact a remote');
  }
}

function assertPrivateMaterializationCommand(args: readonly string[], index: number): void {
  const command = args[index];
  if (!new Set(['update-ref', 'repack', 'fsck']).has(command)) return;
  const git = args.find(value => value.startsWith('--git-dir='))?.slice('--git-dir='.length);
  assert.ok(git && path.basename(git) === 'repository.git' && path.basename(path.dirname(git)).startsWith('gaia-managed-push-'),
    'materialization writes only the operation-private Git repository');
  if (command === 'update-ref') {
    assert.equal(args[index + 1], '--no-deref');
    assert.match(args[index + 2], /^refs\/gaia-advertised-baselines\/[a-f0-9-]{36}\/\d+$/);
    assert.match(args[index + 3], /^[a-f0-9]{40}$/);
    assert.equal(args[index + 4], '0'.repeat(40));
  }
  if (command === 'repack') assert.deepEqual(args.slice(index), ['repack', '-a', '-n']);
}

async function fakeBackend<T>(operation: () => Promise<T>, events: string[], onWrite?: () => void): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.ok(String(input).startsWith('http://backend.invalid/workspaces/github/'));
    const body = JSON.parse(String(init?.body)) as { purpose?: string; repoUrl: string; runId: string };
    assert.equal(body.repoUrl, repositoryUrl);
    assert.equal(body.runId, 'run-1');
    if (String(input).endsWith('/commit-policy')) {
      events.push('policy');
      return Response.json(commitPolicy());
    }
    assert.ok(String(input).endsWith('/token'));
    assert.ok(body.purpose === 'clone' || body.purpose === 'push');
    events.push(`credential:${body.purpose}`);
    if (body.purpose === 'push') onWrite?.();
    return Response.json({ token: `fake-${body.purpose}-token` });
  };
  try { return await operation(); } finally { globalThis.fetch = original; }
}

async function managedPush(f: GitFixture, options: { branch?: string | null; advertisement?: string; onWrite?: () => void } = {}) {
  const events: string[] = [];
  let pushed: readonly string[] | undefined;
  const validated: string[] = [];
  const execute = f.execute((args, configuration) => {
    assert.notEqual(configuration.cwd, f.directory);
    assert.doesNotMatch(JSON.stringify(args), /fake-(?:clone|push)-token|AUTHORIZATION/);
    assert.equal(configuration.env?.GIT_CONFIG_GLOBAL, '/dev/null');
    assert.equal(configuration.env?.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(configuration.env?.GAIA_RUN_TOKEN, undefined);
    const gitDirectory = args.find(argument => argument.startsWith('--git-dir='))?.slice('--git-dir='.length);
    assert.ok(gitDirectory);
    assert.equal(readFileSync(path.join(gitDirectory, 'config'), 'utf8'), bareConfiguration);
    if (args.includes('ls-remote')) {
      events.push('advertised');
      assert.equal(configuration.env?.GAIA_MANAGED_GIT_AUTH_HEADER, `AUTHORIZATION: basic ${Buffer.from('x-access-token:fake-clone-token').toString('base64')}`);
      cpSync(path.dirname(gitDirectory), path.join(f.root, 'retained-private-snapshot'), { recursive: true, force: false, errorOnExist: true });
      return options.advertisement ?? `ref: refs/heads/main\tHEAD\n${f.base}\tHEAD\n${f.base}\trefs/heads/main\n`;
    }
    assert.ok(args.includes('push'), 'unknown credential-bearing command refused before spawn');
    events.push('pushed');
    assert.equal(configuration.env?.GAIA_MANAGED_GIT_AUTH_HEADER, `AUTHORIZATION: basic ${Buffer.from('x-access-token:fake-push-token').toString('base64')}`);
    pushed = [...args];
    return 'OFFLINE_INTERCEPTED_SUCCESS\n';
  }, call => {
    if (call.args.includes('show')) { events.push('validated'); validated.push(call.args.at(-1)!); }
  });
  await fakeBackend(() => createGitActions(execute).gitPush({
    repoUrl: repositoryUrl, cwd: 'repo', ...(options.branch === null ? {} : { branch: options.branch ?? 'main' }),
  }, createContext(f.responses, f.root)), events, options.onWrite);
  writeFileSync(path.join(f.root, 'push-observation.json'), JSON.stringify({ events, pushed, validated }, null, 2) + '\n', { flag: 'wx' });

  return { events, pushed, validated };
}

function assertPushRefused(f: GitFixture, observation: Awaited<ReturnType<typeof managedPush>>) {
  assert.equal(f.responses[0]?.success, false, JSON.stringify(f.responses));
  assert.equal(observation.pushed, undefined);
  assert.ok(!observation.events.includes('credential:push'));
}

function createContext(responses: ActionResponse[], rootDir = path.join(tmpdir(), 'gaia-workspace-root')): ActionContext {
  return {
    sendResp: response => responses.push(response),
    env: {
      rootDir,
      backendHttpUrl: 'http://backend.invalid',
      runToken: 'fake-run-token',
      runId: 'run-1',
    },
    messageId: 'message-1',
    action: 'test',
  };
}

function commitPolicy() {
  return {
    author: { name: 'mygaia[bot]', email: '99+mygaia[bot]@users.noreply.github.com' },
    committer: { name: 'mygaia[bot]', email: '99+mygaia[bot]@users.noreply.github.com' },
    coAuthor: { name: 'example-user', email: '7+example-user@users.noreply.github.com' },
    provenance: {
      runId: 'native-run-1',
      runUrl: 'https://chat.example.com/conversations/conversation-1',
    },
  };
}
