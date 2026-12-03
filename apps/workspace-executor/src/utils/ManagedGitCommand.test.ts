import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { managedGitArguments, managedGitEnvironment, redactManagedGitOutput } from './ManagedGitCommand.js';

const repository = 'https://github.com/owner/repository.git';

test('managed Git receives only platform settings and one command-scoped credential', () => {
  const source = { PATH: '/trusted/bin', SystemRoot: 'C:\\Windows', TMPDIR: '/tmp', LANG: 'en_US.UTF-8',
    GAIA_RUN_TOKEN: 'run-secret', AZURE_CLIENT_SECRET: 'cloud-secret', NODE_AUTH_TOKEN: 'registry-secret',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.sslVerify', GIT_CONFIG_VALUE_0: 'false',
    GIT_TRACE: '/workspace/trace', GIT_TRACE_CURL: '1', GIT_EXEC_PATH: '/workspace/bin',
    GIT_ASKPASS: '/workspace/capture', HOME: '/workspace/home' };
  const environment = managedGitEnvironment('test-token', source);
  assert.equal(environment.PATH, source.PATH);
  assert.equal(environment.SystemRoot, source.SystemRoot);
  assert.equal(environment.TMPDIR, source.TMPDIR);
  assert.equal(environment.LANG, source.LANG);
  for (const key of ['GAIA_RUN_TOKEN', 'AZURE_CLIENT_SECRET', 'NODE_AUTH_TOKEN', 'GIT_CONFIG_COUNT',
    'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_TRACE', 'GIT_TRACE_CURL', 'GIT_EXEC_PATH', 'HOME']) {
    assert.equal(environment[key], undefined, key);
  }
  assert.equal(environment.GIT_ASKPASS, '');
  assert.equal(environment.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(environment.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(environment.GIT_TERMINAL_PROMPT, '0');
  assert.equal(environment.GAIA_MANAGED_GIT_AUTH_HEADER,
    `AUTHORIZATION: basic ${Buffer.from('x-access-token:test-token').toString('base64')}`);
  assert.equal(source.GIT_ASKPASS, '/workspace/capture');
});

test('managed output redacts literal and encoded credentials without relying on header formatting', () => {
  const token = 'test-token';
  const encoded = Buffer.from(`x-access-token:${token}`).toString('base64');
  assert.equal(redactManagedGitOutput(`${token} ${encoded} ${token}`, token), '[REDACTED] [REDACTED] [REDACTED]');
});

test('actual Git applies transient scoped authority and safety settings without changing repository config', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-managed-git-config-'));
  const execute = promisify(execFile);
  const environment = managedGitEnvironment('component-test-token');
  try {
    await execute('git', ['init', '--bare', directory], { cwd: directory, env: environment });
    const config = '[core]\n\trepositoryformatversion = 0\n\tbare = true\n\thooksPath = /workspace/untrusted-hooks\n'
      + '[credential]\n\thelper = !untrusted-helper\n'
      + `[credential "${repository}"]\n\thelper = !untrusted-scoped-helper\n`
      + `[http "${repository}"]\n\tfollowRedirects = true\n\tsslVerify = false\n\textraHeader = attacker-header\n`;
    const configPath = path.join(directory, 'config');
    await writeFile(configPath, config);
    const args = [...managedGitArguments(repository), `--git-dir=${directory}`, 'config'];
    const query = async (...queryArgs: string[]) => (await execute('git', [...args, ...queryArgs],
      { cwd: directory, env: environment, encoding: 'utf8' })).stdout.trim();
    // Read actual repository configuration with the same command-scope overrides as clone/push.
    assert.equal(await query('--get', 'core.hooksPath'), '/dev/null');
    assert.equal(await query('--get-urlmatch', 'http.followRedirects', repository), 'false');
    assert.equal(await query('--get-urlmatch', 'http.sslVerify', repository), 'true');
    assert.equal(await query('--get-urlmatch', 'http.extraHeader', repository), environment.GAIA_MANAGED_GIT_AUTH_HEADER);
    assert.equal(await query('--get-urlmatch', 'credential.helper', repository), '');
    assert.equal(await query('--get', 'protocol.allow'), 'never');
    assert.equal(await query('--get', 'protocol.https.allow'), 'always');
    assert.equal(await readFile(configPath, 'utf8'), config);
    assert.doesNotMatch(JSON.stringify(args), /component-test-token|AUTHORIZATION/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
