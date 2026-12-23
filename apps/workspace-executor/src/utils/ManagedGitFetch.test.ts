import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile, type ExecFileException } from 'node:child_process';
import { cp, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { ActionContext } from '@gaia-framework/action-executor-core';
import type { GitExecFile } from './index.js';
import { managedGitEnvironment } from './ManagedGitCommand.js';
import { executeManagedFetch, importManagedFetch, observeManagedFetch, type ManagedFetchInput } from './ManagedGitFetch.js';
import { executeManagedPush } from './ManagedGitPush.js';
import { createGitActions } from '../actions/index.js';

// SOURCE DRAFT ONLY. All HTTPS operations are intercepted BEFORE spawn. No real credentials.
// Fixtures, command logs and each private acquisition snapshot are retained, including failures.
const URL = 'https://github.com/owner/repository.git';
const TOKEN = 'qualification-fake-read-token';
const BARE_CONFIG = '[core]\nrepositoryformatversion = 0\nbare = true\n';
const gitExecutable = process.env.GAIA_MANAGED_GIT_EXECUTABLE ?? 'git';
interface PortOptions {
  advertisement?: string;
  failTransport?: boolean;
  wrongObject?: boolean;
  afterAcquisition?: () => Promise<void>;
  beforeRefUpdate?: () => Promise<void>;
}

function rawGit(args: readonly string[], cwd: string, env = managedGitEnvironment(undefined)): Promise<string> {
  const configurationOnly = args.includes('config') || (args.includes('remote') && args.includes('set-url'));
  assert.ok(configurationOnly || args.every(value => !/^https?:\/\//i.test(value)), 'fixture port must never spawn a network command');
  return new Promise((resolve, reject) => execFile(gitExecutable,
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, env, encoding: 'utf8' },
    (error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout)));
}

test('Local Docker observes all retained tracking refs and refuses a stale ref change before import', async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'gaia-retained-tracking-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = path.join(root, '.git');
  for (const directory of ['objects/pack', 'objects/info', 'refs']) await mkdir(path.join(git, directory), { recursive: true });
  await writeFile(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(path.join(git, 'config'), '[core]\nrepositoryformatversion = 0\nbare = false\n');
  const oid = 'a'.repeat(40);
  const refs = Array.from({ length: 256 }, (_, index) => `${oid} refs/remotes/origin/pr-${index}\n`).join('');
  const retained = 'refs/remotes/origin/release/a+b';
  const setTracking = (tip: string) => writeFile(path.join(git, 'packed-refs'), refs + `${tip} ${retained}\n`);
  await setTracking(oid);
  const input: ManagedFetchInput = {
    root, cwd: root, repoUrl: URL, remote: 'origin', localDocker: true,
    readCredential: async () => assert.fail('No remote access during observation'),
    executeGit: (_binary, args, options, callback) => {
      void rawGit(args, options.cwd, options.env).then(stdout => callback(null, stdout, ''), error => callback(error, '', ''));
    },
  };
  const original = await observeManagedFetch(input);
  assert.equal(Object.keys(original.tracking).length, 257);
  assert.equal(original.tracking[retained], oid);
  await assert.rejects(observeManagedFetch({ ...input, localDocker: false }), /tracking ref limit/);
  await setTracking('b'.repeat(40));
  await assert.rejects(importManagedFetch(input, original, 'main', oid, 'unused.bundle', () => assert.fail('Unexpected import')),
    /tracking refs changed before delivery/);
});

async function fixture() {
  const base = process.env.GAIA_MANAGED_GIT_FIXTURE_ROOT ?? path.join(tmpdir(), 'gaia-managed-fetch-draft');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, 'retained-'));
  const workspace = path.join(root, 'workspace');
  const remote = path.join(root, 'remote');
  const source = path.join(workspace, 'repo');
  await mkdir(workspace);
  await mkdir(remote);
  await rawGit(['init', '-b', 'main'], remote);
  await rawGit(['config', 'user.name', 'Earlier Human'], remote);
  await rawGit(['config', 'user.email', 'human@example.invalid'], remote);
  await writeFile(path.join(remote, 'tracked'), 'base\n');
  await rawGit(['add', 'tracked'], remote);
  await rawGit(['commit', '-m', 'historical human base'], remote);
  const baseId = (await rawGit(['rev-parse', 'HEAD'], remote)).trim();
  await rawGit(['clone', '--no-local', '--', remote, source], workspace);
  await rawGit(['remote', 'set-url', 'origin', URL], source);
  await rawGit(['checkout', '-b', 'human-feature'], remote);
  await writeFile(path.join(remote, 'human-only'), 'previous human content\n');
  await rawGit(['add', 'human-only'], remote);
  await rawGit(['commit', '-m', 'previous human feature'], remote);
  const featureId = (await rawGit(['rev-parse', 'HEAD'], remote)).trim();
  await rawGit(['checkout', 'main'], remote);
  await writeFile(path.join(remote, 'tracked'), 'new remote main\n');
  await rawGit(['commit', '-am', 'remote human advancement'], remote);
  const mainId = (await rawGit(['rev-parse', 'HEAD'], remote)).trim();
  await writeFile(path.join(source, 'tracked'), 'staged user change\n');
  await rawGit(['add', 'tracked'], source);
  await writeFile(path.join(source, 'tracked'), 'unstaged user change\n');
  await writeFile(path.join(source, 'untracked'), 'keep user file\n');
  await writeFile(path.join(source, '.git', 'FETCH_HEAD'), 'keep existing FETCH_HEAD\n');
  const heads = `ref: refs/heads/main\tHEAD\n${mainId}\tHEAD\n${mainId}\trefs/heads/main\n${featureId}\trefs/heads/human-feature\n`;
  const calls: Array<{ args: readonly string[]; cwd: string; credential: boolean }> = [];
  const privateRoots = new Set<string>();
  let sequence = 0;
  async function capture(): Promise<void> {
    const folder = path.join(root, 'private-snapshots', String(++sequence).padStart(4, '0'));
    await mkdir(folder, { recursive: true });
    for (const temporary of privateRoots) await cp(temporary, path.join(folder, path.basename(temporary)), { recursive: true, errorOnExist: true });
    await writeFile(path.join(root, 'calls.json'), JSON.stringify(calls, null, 2));
  }
  async function serveOfflineTransport(args: string[], privateGit: string | undefined,
    commandOptions: Parameters<GitExecFile>[2], options: PortOptions, credential: boolean): Promise<string> {
    assert.equal(credential, true);
    assert.ok(privateGit && privateRoots.has(path.dirname(privateGit)));
    assert.equal(commandOptions.cwd, privateGit);
    assert.equal(await readFile(path.join(privateGit, 'config'), 'utf8'), BARE_CONFIG);
    assert.ok(!args.some(value => value.includes(TOKEN)));
    assert.ok(args.includes(URL));
    if (options.failTransport) throw new Error(`blocked fake transport ${TOKEN}`);
    if (args.includes('ls-remote')) return options.advertisement ?? heads;
    assert.ok(args.includes('fetch'));
    const refspecs = args.slice(args.indexOf(URL) + 1);
    assert.ok(refspecs.every(value => /^[a-f0-9]{40}:refs\/heads\//.test(value)));
    const output = await rawGit(['-c', 'protocol.file.allow=always', `--git-dir=${privateGit}`,
      'fetch', '--atomic', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules',
      '--no-auto-maintenance', '--', remote, ...refspecs], privateGit);
    if (options.wrongObject) await rawGit([`--git-dir=${privateGit}`, 'update-ref', 'refs/heads/main', baseId], privateGit);
    await options.afterAcquisition?.();

    return output;
  }
  function port(options: PortOptions = {}): GitExecFile {
    return (_executable, original, commandOptions, callback) => {
      const args = [...original];
      const privateGit = args.find(value => value.startsWith('--git-dir='))?.slice('--git-dir='.length);
      const paths = [...args.filter(value => !value.startsWith('-')), ...(privateGit ? [privateGit] : [])];
      for (const value of paths) {
        if (path.basename(value) === 'repository.git' && path.basename(path.dirname(value)).startsWith('gaia-managed-fetch-')) privateRoots.add(path.dirname(value));
        if (path.basename(value) === 'objects.bundle' && path.basename(path.dirname(value)).startsWith('gaia-managed-fetch-')) privateRoots.add(path.dirname(value));
      }
      const credential = commandOptions.env?.GAIA_MANAGED_GIT_AUTH_HEADER !== undefined;
      calls.push({ args, cwd: commandOptions.cwd, credential });
      void (async () => {
        assert.equal(commandOptions.env?.RUN_TOKEN, undefined);
        assert.equal(commandOptions.env?.RUN_REFRESH_TOKEN, undefined);
        assert.equal(commandOptions.env?.AZURE_CLIENT_SECRET, undefined);
        assert.ok(args.includes('core.hooksPath=/dev/null'));
        assert.ok(args.includes('core.fsmonitor=false'));
        const net = args.some(value => /^https?:\/\//i.test(value));
        if (net) return serveOfflineTransport(args, privateGit, commandOptions, options, credential);
        assert.equal(credential, false, 'source and private object readers must never receive a token');
        if (args.includes('update-ref') && privateGit === path.join(source, '.git')) await options.beforeRefUpdate?.();
        return rawGit(args, commandOptions.cwd, commandOptions.env);
      })().then(async stdout => {
        await capture();
        callback(null, stdout, '');
      }, async error => {
        await capture();
        callback(error as ExecFileException, '', 'retained offline failure');
      }).catch(error => callback(error as ExecFileException, '', 'offline evidence capture failed'));
    };
  }
  const input = (options: PortOptions = {}): ManagedFetchInput => ({
    root: workspace, cwd: source, repoUrl: URL,
    remote: 'origin', readCredential: async () => ({ token: TOKEN }), executeGit: port(options)
  });

  return { root, workspace, remote, source, baseId, mainId, featureId, heads, calls, input };
}

async function protectedState(source: string) {
  return {
    head: await rawGit(['rev-parse', 'HEAD'], source), status: await rawGit(['status', '--porcelain'], source),
    staged: await rawGit(['diff', '--cached', '--binary'], source),
    indexSha256: createHash('sha256').update(await readFile(path.join(source, '.git', 'index'))).digest('hex'),
    worktree: await readFile(path.join(source, 'tracked'), 'utf8'), untracked: await readFile(path.join(source, 'untracked'), 'utf8'),
    fetchHead: await readFile(path.join(source, '.git', 'FETCH_HEAD'), 'utf8')
  };
}

test('default fetch imports every advertised immutable head and preserves staged/worktree/HEAD/FETCH_HEAD', async () => {
  const f = await fixture();
  const before = await protectedState(f.source);
  const result = await executeManagedFetch(f.input());
  assert.deepEqual(JSON.parse(result.stdout), { fetchedHeads: 2, updatedRef: 'refs/remotes/origin/main', objectId: f.mainId });
  assert.equal((await rawGit(['rev-parse', 'refs/remotes/origin/main'], f.source)).trim(), f.mainId);
  assert.equal((await rawGit(['cat-file', '-t', f.featureId], f.source)).trim(), 'commit');
  assert.deepEqual(await protectedState(f.source), before);
});
test('explicit branch updates only that remote-tracking ref, retaining default tracking state', async () => {
  const f = await fixture();
  const before = await protectedState(f.source);
  await executeManagedFetch({ ...f.input(), branch: 'human-feature' });
  assert.equal((await rawGit(['rev-parse', 'refs/remotes/origin/human-feature'], f.source)).trim(), f.featureId);
  assert.equal((await rawGit(['rev-parse', 'refs/remotes/origin/main'], f.source)).trim(), f.baseId);
  assert.deepEqual(await protectedState(f.source), before);
});
test('successful authenticated empty advertisement is a no-op', async () => {
  const f = await fixture();
  const before = await protectedState(f.source);
  assert.deepEqual(JSON.parse((await executeManagedFetch(f.input({ advertisement: '' }))).stdout), { fetchedHeads: 0 });
  assert.ok(!f.calls.some(call => call.args.includes('fetch')));
  assert.deepEqual(await protectedState(f.source), before);
});
test('unknown default and missing explicit branch refuse before acquisition', async t => {
  for (const mode of ['no-default', 'missing-branch']) await t.test(mode, async () => {
    const f = await fixture();
    const before = await protectedState(f.source);
    const input = mode === 'no-default' ? f.input({ advertisement: `${f.mainId}\trefs/heads/main\n` }) : { ...f.input(), branch: 'absent' };
    await assert.rejects(executeManagedFetch(input), /branch is unavailable/);
    assert.ok(!f.calls.some(call => call.args.includes('fetch')));
    assert.deepEqual(await protectedState(f.source), before);
  });
});
test('ambiguous advertisement and a branch refspec are rejected', async t => {
  const f = await fixture();
  await t.test('duplicate branch', () => assert.rejects(executeManagedFetch(f.input({ advertisement: f.heads + `${f.mainId}\trefs/heads/main\n` })), /duplicate remote branch/));
  await t.test('refspec input', () => assert.rejects(executeManagedFetch({ ...f.input(), branch: 'main:other' }), /explicit branch/));
});
test('advertisement head limit refuses before fetch', async () => {
  const f = await fixture();
  const advertisement = Array.from({ length: 257 }, (_, n) => `${f.mainId}\trefs/heads/b${n}\n`).join('');
  await assert.rejects(executeManagedFetch({ ...f.input({ advertisement }), branch: 'b0' }), /branch limit/);
  assert.ok(!f.calls.some(call => call.args.includes('fetch')));
});
test('wrong acquired immutable head never reaches source import', async () => {
  const f = await fixture();
  const before = await protectedState(f.source);
  await assert.rejects(executeManagedFetch(f.input({ wrongObject: true })), /differs from advertisement/);
  assert.ok(!f.calls.some(call => call.args.includes('unbundle')));
  assert.deepEqual(await protectedState(f.source), before);
});
test('transport failures redact the synthetic token and preserve offline private evidence', async () => {
  const f = await fixture();
  await assert.rejects(executeManagedFetch(f.input({ failTransport: true })), error => {
    assert.ok(error instanceof Error);
    assert.ok(!error.message.includes(TOKEN));
    assert.match(error.message, /REDACTED/);
    return true;
  });
  assert.ok((await stat(path.join(f.root, 'private-snapshots'))).isDirectory());
});
test('expired read credential never reaches a credential-bearing command', async () => {
  const f = await fixture();
  await assert.rejects(executeManagedFetch({ ...f.input(), readCredential: async () => ({ token: TOKEN, expiresAt: '2000-01-01T00:00:00Z' }) }), /invalid read credential/);
  assert.ok(!f.calls.some(call => call.credential));
});
test('concurrent tracking ref advancement is retained by the exact old-OID CAS', async () => {
  const f = await fixture();
  const concurrent = (await rawGit(['-c', 'user.name=Concurrent Human', '-c', 'user.email=concurrent@example.invalid',
    'commit-tree', `${f.baseId}^{tree}`, '-p', f.baseId, '-m', 'concurrent tracking authority'], f.source)).trim();
  const before = await protectedState(f.source);
  await assert.rejects(executeManagedFetch(f.input({
    beforeRefUpdate: async () => {
      await rawGit(['update-ref', 'refs/remotes/origin/main', concurrent], f.source);
    }
  })), /cannot lock ref|expected/);
  assert.equal((await rawGit(['rev-parse', 'refs/remotes/origin/main'], f.source)).trim(), concurrent);
  assert.equal((await rawGit(['cat-file', '-t', f.featureId], f.source)).trim(), 'commit', 'verified imported objects remain after CAS failure');
  assert.deepEqual(await protectedState(f.source), before);
});
test('source object and selected ref/reflog directory junctions refuse without mutation', async t => {
  for (const suffix of ['objects', 'objects/pack', 'objects/ab', 'refs/remotes/origin', 'logs/refs/remotes/origin']) await t.test(suffix, async () => {
    const f = await fixture();
    const target = path.join(f.source, '.git', suffix);
    await mkdir(path.dirname(target), { recursive: true });
    try { await stat(target); } catch { await mkdir(target); }
    const retained = target + '-retained';
    await rename(target, retained);
    await symlink(retained, target, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(executeManagedFetch(f.input()), /aliased metadata|reference storage path/);
    assert.ok(!f.calls.some(call => call.args.includes('unbundle')));
  });
});
test('packed-refs and destination ref hardlinks refuse', async t => {
  for (const suffix of ['packed-refs', 'refs/remotes/origin/main', 'pack-file']) await t.test(suffix, async () => {
    const f = await fixture();
    const pack = (await readdir(path.join(f.source, '.git', 'objects', 'pack'))).find(name => name.endsWith('.pack'));
    assert.ok(pack);
    const target = suffix === 'pack-file' ? path.join(f.source, '.git', 'objects', 'pack', pack) : path.join(f.source, '.git', suffix);
    await mkdir(path.dirname(target), { recursive: true });
    if (suffix === 'refs/remotes/origin/main') await writeFile(target, f.baseId + '\n');
    await link(target, target + '-retained-hardlink');
    await assert.rejects(executeManagedFetch(f.input()), /aliased metadata file/);
    assert.ok(!f.calls.some(call => call.args.includes('unbundle')));
  });
});
test('symbolic tracking ref refuses instead of following it to a local branch', async () => {
  const f = await fixture();
  await rawGit(['symbolic-ref', 'refs/remotes/origin/main', 'refs/heads/main'], f.source);
  const before = await protectedState(f.source);
  await assert.rejects(executeManagedFetch(f.input()), /symbolic tracking ref|aliased tracking ref/);
  assert.deepEqual(await protectedState(f.source), before);
});
test('shallow/graft/alternate/promisor metadata refuse', async t => {
  for (const suffix of ['shallow', 'info/grafts', 'objects/info/alternates', 'objects/pack/example.promisor']) await t.test(suffix, async () => {
    const f = await fixture();
    await writeFile(path.join(f.source, '.git', suffix), suffix === 'shallow' ? f.baseId + '\n' : '');
    await assert.rejects(executeManagedFetch(f.input()), /graph authority|partial repository/);
    assert.ok(!f.calls.some(call => call.credential));
  });
});
test('packed replacement refs are refused even when no loose replacement directory exists', async () => {
  const f = await fixture();
  await rawGit(['replace', f.baseId, f.baseId], f.source);
  await rawGit(['--no-replace-objects', 'pack-refs', '--all', '--prune'], f.source);
  await assert.rejects(executeManagedFetch(f.input()), /replacement refs/);
  assert.ok(!f.calls.some(call => call.credential));
});
test('object directory inode exchange during acquisition refuses before import', async () => {
  const f = await fixture();
  await assert.rejects(executeManagedFetch(f.input({
    afterAcquisition: async () => {
      const objects = path.join(f.source, '.git', 'objects');
      await rename(objects, objects + '-retained');
      await cp(objects + '-retained', objects, { recursive: true });
    }
  })), /metadata identity changed/);
  assert.ok(!f.calls.some(call => call.args.includes('unbundle')));
});
test('hostile source TLS/proxy/header/URL config cannot enter the credential-bearing context', async () => {
  const f = await fixture();
  for (const [key, value] of [['http.proxy', 'http://127.0.0.1:1'], ['http.sslCAInfo', path.join(f.root, 'nonexistent-ca')],
  ['http.extraHeader', 'X-Workspace-Controlled: yes'], ['url.http://127.0.0.1:1/.insteadOf', 'https://github.com/']]) {
    await rawGit(['config', key, value], f.source);
  }
  const previous = process.env.RUN_TOKEN;
  process.env.RUN_TOKEN = 'qualification-fake-run-sentinel';
  try { await executeManagedFetch(f.input()); } finally {
    if (previous === undefined) delete process.env.RUN_TOKEN; else process.env.RUN_TOKEN = previous;
  }
  assert.equal(f.calls.filter(call => call.credential).length, 2);
});
test('actual action composition requests only compatible clone/read authority', { concurrency: false }, async () => {
  const f = await fixture();
  const originalFetch = globalThis.fetch;
  const requests: unknown[] = [];
  const responses: unknown[] = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://qualification.invalid/workspaces/github/token');
    const body: unknown = JSON.parse(String(options?.body));
    requests.push(body);
    assert.deepEqual(body, { purpose: 'clone', repoUrl: URL, runId: 'run-qualification' });
    return new Response(JSON.stringify({ token: TOKEN }), { status: 200 });
  };
  try {
    const context = {
      env: { rootDir: f.workspace, backendHttpUrl: 'https://qualification.invalid', runId: 'run-qualification', runToken: 'fake-run-token' },
      messageId: 'fetch-qualification', sendResp: (value: unknown) => responses.push(value)
    } as unknown as ActionContext;
    await createGitActions(f.input().executeGit).gitFetch({ repoUrl: URL, cwd: 'repo' }, context);
    assert.equal(requests.length, 1);
    assert.equal((responses[0] as { success: boolean }).success, true);
  } finally { globalThis.fetch = originalFetch; }
});
test('outside cwd refuses before Git or backend authority requests', async () => {
  const f = await fixture();
  const responses: unknown[] = [];
  const context = { env: { rootDir: f.workspace }, messageId: 'outside', sendResp: (value: unknown) => responses.push(value) } as unknown as ActionContext;
  await createGitActions(() => assert.fail('Git must not run')).gitFetch({ repoUrl: URL, cwd: '..' }, context);
  assert.equal((responses[0] as { success: boolean }).success, false);
});

test('a .git file pointing outside the Workspace refuses before read credentials or local writes', async () => {
  const f = await fixture();
  await rename(path.join(f.source, '.git'), path.join(f.source, '.git-retained'));
  await writeFile(path.join(f.source, '.git'), `gitdir: ${path.join(f.remote, '.git')}\n`);
  let credentials = 0;
  await assert.rejects(executeManagedFetch({
    ...f.input(), readCredential: async () => {
      credentials++;
      return { token: TOKEN };
    }
  }), /escapes the Workspace/);
  assert.equal(credentials, 0);
  assert.ok(!f.calls.some(call => call.args.includes('unbundle') || call.args.includes('update-ref')));
});

test('missing advertised human objects refuse push before fetch and permit the same immutable Run commit after fetch', async () => {
  const f = await fixture();
  const source = path.join(f.workspace, process.platform === 'win32' ? 'repo ; transport' : 'repo ; "quoted" transport');
  await rename(f.source, source);
  const runMessage = 'A compliant Run commit\n\nCo-authored-by: Earlier Human <human@example.invalid>\nGAIA-Run-Id: run-qualification\n';
  const commit = (await rawGit(['-c', 'user.name=GAIA App', '-c', 'user.email=gaia@example.invalid',
    'commit-tree', `${f.baseId}^{tree}`, '-p', f.baseId, '-m', runMessage], source,
    {
      ...managedGitEnvironment(undefined), GIT_AUTHOR_NAME: 'GAIA App', GIT_AUTHOR_EMAIL: 'gaia@example.invalid',
      GIT_COMMITTER_NAME: 'GAIA App', GIT_COMMITTER_EMAIL: 'gaia@example.invalid'
    })).trim();
  await rawGit(['update-ref', 'refs/heads/gaia-run', commit], source);
  const protectedBefore = await protectedState(source);
  let pushed = 0;
  let metadataValidated = 0;
  let serial = 0;
  const pushObservations: Array<{ args: readonly string[]; credential: boolean; borrowedObjects?: string }> = [];
  const port: GitExecFile = (_executable, args, options, callback) => {
    pushObservations.push({ args, credential: options.env?.GAIA_MANAGED_GIT_AUTH_HEADER !== undefined, borrowedObjects: options.env?.GIT_ALTERNATE_OBJECT_DIRECTORIES });
    void (async () => {
      const transport = args.includes(URL);
      if (transport) {
        assert.ok(options.env?.GAIA_MANAGED_GIT_AUTH_HEADER);
        assert.equal(options.env?.GIT_ALTERNATE_OBJECT_DIRECTORIES, undefined);
        const privateGit = args.find(value => value.startsWith('--git-dir='))?.slice('--git-dir='.length);
        assert.ok(privateGit);
        await assert.rejects(stat(path.join(privateGit, 'objects', 'info', 'alternates')), { code: 'ENOENT' });
        if (args.includes('ls-remote')) return f.heads;
        assert.ok(args.includes('push'));
        assert.ok(args.includes(`${commit}:refs/heads/gaia-run`));
        assert.ok(args.includes('--force-with-lease=refs/heads/gaia-run:'));
        await rawGit([`--git-dir=${privateGit}`, 'cat-file', '-e', `${f.featureId}^{commit}`], privateGit);
        await rawGit([`--git-dir=${privateGit}`, 'cat-file', '-e', `${commit}^{commit}`], privateGit);
        pushed++;
        return 'offline intercepted immutable push';
      }
      assert.equal(options.env?.GAIA_MANAGED_GIT_AUTH_HEADER, undefined);
      return rawGit(args, options.cwd, options.env);
    })().then(async stdout => {
      const git = args.find(value => value.startsWith('--git-dir='))?.slice('--git-dir='.length);
      if (git && path.basename(path.dirname(git)).startsWith('gaia-managed-push-')) {
        await cp(path.dirname(git), path.join(f.root, 'push-private-snapshots', String(++serial)), { recursive: true });
      }
      await writeFile(path.join(f.root, 'push-calls.json'), JSON.stringify(pushObservations, null, 2));
      callback(null, stdout, '');
    }, async error => {
      const git = args.find(value => value.startsWith('--git-dir='))?.slice('--git-dir='.length);
      if (git && path.basename(path.dirname(git)).startsWith('gaia-managed-push-')) {
        await cp(path.dirname(git), path.join(f.root, 'push-private-snapshots', String(++serial)), { recursive: true });
      }
      await writeFile(path.join(f.root, 'push-calls.json'), JSON.stringify(pushObservations, null, 2));
      callback(error as ExecFileException, '', 'retained pre/post-fetch push evidence');
    }).catch(error => callback(error as ExecFileException, '', 'push evidence capture failed'));
  };
  const push = (onWrite?: () => Promise<void>) => executeManagedPush({
    cwd: source, repoUrl: URL, branch: 'gaia-run', executeGit: port,
    readCredential: async () => ({ token: TOKEN }), writeCredential: async () => {
      await onWrite?.();
      return { token: 'fake-write-token' };
    },
    validateMetadata: value => {
      assert.ok(value.startsWith('GAIA App\0gaia@example.invalid\0GAIA App\0gaia@example.invalid\0'));
      assert.ok(value.includes(runMessage));
      metadataValidated++;
    }
  });
  await assert.rejects(push());
  assert.ok(pushObservations.some(row => row.args.includes('cat-file') && row.args.includes(`${f.mainId}^{commit}`)));
  assert.equal(pushed, 0);
  assert.equal(metadataValidated, 0);
  await executeManagedFetch({ ...f.input(), cwd: source });
  assert.equal((await rawGit(['for-each-ref', '--format=%(refname)', '--contains', f.featureId], source)).trim(), '', 'unselected fetched human feature must remain unreferenced in the source');
  const sourceRefs = await rawGit(['for-each-ref', '--format=%(refname)%00%(objectname)'], source);
  const objects = path.join(source, '.git', 'objects');
  const retainedObjects = objects + '-retained-after-materialization';
  let objectsDetached = false;
  try {
    await push(async () => {
      await rename(objects, retainedObjects);
      objectsDetached = true;
      await mkdir(objects);
    });
  } finally {
    if (objectsDetached) {
      await rename(objects, objects + '-empty-retained');
      await rename(retainedObjects, objects);
    }
  }
  assert.equal(pushed, 1);
  assert.equal(metadataValidated, 1);
  const borrowed = pushObservations.filter(row => row.borrowedObjects !== undefined);
  assert.ok(borrowed.some(row => row.args.includes('repack')));
  assert.ok(borrowed.every(row => !row.credential && !row.args.includes('fetch') && !row.args.includes('push') && row.args.includes('protocol.allow=never')));
  assert.ok(pushObservations.some(row => row.args.includes('fsck') && row.borrowedObjects === undefined && !row.credential));
  assert.deepEqual(await protectedState(source), protectedBefore);
  assert.equal(await rawGit(['for-each-ref', '--format=%(refname)%00%(objectname)'], source), sourceRefs, 'all generated baseline anchors remain private');
});

interface FixtureGitFailure extends Error { code?: number | string; stdout?: string; stderr?: string }

async function actualStorageFixture(f: Awaited<ReturnType<typeof fixture>>, format: string,
  label: string, t: import('node:test').TestContext): Promise<string | undefined> {
  const repository = path.join(f.workspace, label);
  await mkdir(repository);
  try {
    const stdout = await rawGit(['init', '--initial-branch=main', `--ref-format=${format}`, '.'], repository);
    await writeFile(path.join(f.root, `${label}-actual-init.json`), JSON.stringify({
      status: 'ACTUAL_GIT_INIT_SUCCEEDED', format, repository, stdout, actualRuntimeExecuted: true,
      qualification: 'Owned local Git backend setup only; not remote/native approval',
    }, null, 2));
    return repository;
  } catch (error) {
    const failure = error as FixtureGitFailure;
    const witness = {
      status: 'ACTUAL_GIT_INIT_REFUSAL', format, repository,
      code: failure.code, stdout: failure.stdout, stderr: failure.stderr, message: failure.message
    };
    await writeFile(path.join(f.root, `${label}-actual-init.json`), JSON.stringify(witness, null, 2));
    const unsupportedOption = failure.code === 129 && /unknown option[^\r\n]*ref-format/i.test(failure.stderr ?? '');
    const unsupportedFormat = failure.code === 128 && /(?:unknown|unsupported) (?:ref|reference) storage format/i.test(failure.stderr ?? '');
    if (!unsupportedOption && !unsupportedFormat) throw error;
    t.skip(`Actual Git does not support this init format/option; retained ${label}-actual-init.json (not a guard PASS)`);
    return undefined;
  }
}

async function retainedStoreInventory(root: string): Promise<Array<{ path: string; bytes: string; device: string; inode: string; sha256: string }>> {
  const result: Array<{ path: string; bytes: string; device: string; inode: string; sha256: string }> = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      assert.ok(!entry.isSymbolicLink());
      const value = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(value);
      else {
        assert.ok(entry.isFile());
        const metadata = await stat(value, { bigint: true });
        result.push({
          path: path.relative(root, value), bytes: metadata.size.toString(), device: metadata.dev.toString(),
          inode: metadata.ino.toString(), sha256: createHash('sha256').update(await readFile(value)).digest('hex')
        });
      }
    }
  };
  await walk(root);
  return result;
}

async function assertStorageRefusal(f: Awaited<ReturnType<typeof fixture>>, cwd: string): Promise<void> {
  let credentials = 0;
  const beforeCalls = f.calls.length;
  await assert.rejects(executeManagedFetch({
    ...f.input(), cwd, readCredential: async () => {
      credentials++;
      return { token: TOKEN };
    }
  }), /unsupported or ambiguous reference storage declaration|nondefault reference storage path/);
  const calls = f.calls.slice(beforeCalls);
  assert.ok(calls.some(call => call.args.includes('config') && call.args.includes('--null')
    && call.args.includes('--list') && call.args.includes('--includes')), 'guard must observe the actual included effective config');
  assert.equal(credentials, 0, 'ref storage must refuse before the read credential callback');
  assert.ok(!calls.some(call => call.credential || call.args.includes('unbundle') || call.args.includes('update-ref')));
}

test('real reftable backend with a static external store alias refuses before credentials or local writes', async t => {
  const f = await fixture();
  const repository = await actualStorageFixture(f, 'reftable', 'reftable-source', t);
  if (!repository) return;
  const actual = (await rawGit(['config', '--includes', '--get-all', 'extensions.refStorage'], repository)).trim();
  assert.equal(actual, 'reftable', 'init must have created the real backend, not an arbitrary injected declaration');
  await rawGit(['-c', 'protocol.file.allow=always', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules',
    '--no-auto-maintenance', '--', f.remote, `${f.baseId}:refs/heads/storage-fixture`], repository);
  assert.equal((await rawGit(['rev-parse', 'refs/heads/storage-fixture'], repository)).trim(), f.baseId);
  const table = path.join(repository, '.git', 'reftable');
  assert.ok((await stat(table)).isDirectory());
  const external = path.join(f.root, 'outside-workspace-reftable');
  await rename(table, external);
  await symlink(external, table, process.platform === 'win32' ? 'junction' : 'dir');
  const before = await retainedStoreInventory(external);
  assert.ok(before.length > 0, 'real initialized/fetched storage must contain actual ref data');
  await assertStorageRefusal(f, repository);
  assert.deepEqual(await retainedStoreInventory(external), before);
});
test('actual files-URI backend init, when supported, refuses its effective nondefault storage before writes', async t => {
  const f = await fixture();
  const external = path.join(f.root, 'outside-workspace-files');
  await mkdir(external);
  const format = `files://${external.replaceAll('\\', '/')}`;
  const repository = await actualStorageFixture(f, format, 'files-uri-source', t);
  if (!repository) return;
  const declaration = (await rawGit(['config', '--includes', '--get-all', 'extensions.refStorage'], repository)).replace(/\r?\n$/, '');
  assert.equal(declaration, format, 'successful URI creation must actually persist its effective URI, not silently default files');
  await rawGit(['-c', 'protocol.file.allow=always', 'fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules',
    '--no-auto-maintenance', '--', f.remote, `${f.baseId}:refs/heads/storage-fixture`], repository);
  assert.equal((await rawGit(['rev-parse', 'refs/heads/storage-fixture'], repository)).trim(), f.baseId);
  const before = await retainedStoreInventory(external);
  assert.ok(before.length > 0, 'actual URI storage must contain the populated branch, not a guessed mapping');
  await assertStorageRefusal(f, repository);
  assert.deepEqual(await retainedStoreInventory(external), before);
});
test('one exact files declaration through actual include remains supported without show-ref-format', async () => {
  const f = await fixture();
  const include = path.join(f.source, '.git', 'refstore-config');
  await writeFile(include, '[extensions]\nrefStorage = files\n[qualification]\nmultiline = "one\\ntwo"\n');
  await rawGit(['config', 'include.path', include], f.source);
  const effective = await rawGit(['config', '--null', '--list', '--includes'], f.source);
  assert.ok(effective.includes('extensions.refstorage\nfiles\0'));
  assert.ok(effective.includes('qualification.multiline\none\ntwo\0'), 'LF values must remain one NUL record');
  const before = await protectedState(f.source);
  await executeManagedFetch(f.input());
  assert.deepEqual(await protectedState(f.source), before);
  assert.ok(!f.calls.some(call => call.args.includes('--show-ref-format')), 'ordinary files support adds no new flag dependency');
});
test('duplicate effective files declarations refuse instead of trusting last-wins config', async () => {
  const f = await fixture();
  const include = path.join(f.source, '.git', 'duplicate-refstore-config');
  await writeFile(include, '[extensions]\nrefStorage = files\nrefStorage = files\n');
  await rawGit(['config', 'include.path', include], f.source);
  const effective = await rawGit(['config', '--null', '--list', '--includes'], f.source);
  assert.equal(effective.split('extensions.refstorage\nfiles\0').length - 1, 2);
  await assertStorageRefusal(f, f.source);
});
test('actual included URI declaration is a policy refusal, independently of backend redirection capability', async () => {
  const f = await fixture();
  const outside = path.join(f.root, 'uri-policy-target');
  await mkdir(outside);
  const value = `files://${outside.replaceAll('\\', '/')}`;
  const include = path.join(f.source, '.git', 'uri-refstore-config');
  await writeFile(include, `[extensions]\nrefStorage = "${value}"\n`);
  await rawGit(['config', 'include.path', include], f.source);
  const effective = await rawGit(['config', '--null', '--list', '--includes'], f.source);
  assert.ok(effective.includes(`extensions.refstorage\n${value}\0`));
  // This is a declaration-policy case on the original format-0 files fixture, NOT a claim of a working URI backend.
  // Any unexpected failure to read this fixture remains a real test failure, never a fabricated guard PASS.
  const before = await retainedStoreInventory(outside);
  await rawGit(['rev-parse', '--is-inside-work-tree'], f.source);
  await assertStorageRefusal(f, f.source);
  assert.deepEqual(await retainedStoreInventory(outside), before);
});
