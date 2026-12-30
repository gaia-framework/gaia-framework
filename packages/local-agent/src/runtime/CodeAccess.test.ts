import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { codeActions } from '../code/Action.js';
import { configureCode, git, settings } from '../code/Grant.js';

test('signed tasks enforce read-only, workspace and connection-scoped full access locally', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gaia-access-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const repository = join(root, 'calendar');
  const worktrees = join(root, 'trees');
  const config = join(root, 'grants.json');
  await mkdir(repository);
  await mkdir(worktrees);
  await git(repository, ['init', '--template=', '-q', '-b', 'main']);
  await git(repository, ['commit', '-q', '--allow-empty', '-m', 'initial']);
  const revision = await configureCode(config, 'calendar', { repository, worktrees, branch: 'main' });
  const key = await readFile((await settings(config)).grants.calendar.keyFile);
  const connect = (full: boolean, shell = true) => codeActions(config, { read: true, write: true, shell }, undefined, full);
  const core = connect(true);
  const task = (accessMode: string) => ({ id: randomUUID(), owner: 'qa', branch: 'main', accessMode });

  async function send(agent: typeof core, scope: object, op: string, args: unknown[] = []) {
    const body = JSON.stringify({ task: scope, op, args, handle: 'calendar', revision,
      expires: Date.now() + 30000, nonce: randomUUID() });
    const mac = createHmac('sha256', key).update(body).digest('hex');
    type Result = { accepted: boolean; result?: { base?: string; branch?: string; systemLease?: string; output?: string; exitCode?: number } };
    let reply: Result = { accepted: false };
    await agent.handleMessage({ id: randomUUID(), action: 'local_agent_code_workspace', payload: { body, mac } }, {
      env: { rootDir: root, allowedRoots: [repository, worktrees] },
      sendResp(response) { reply = response.payload as Result; },
    });
    return reply;
  }

  const read = task('read');
  const reader = { ...read, ...(await send(core, read, 'clone')).result };
  assert.ok(reader.base);
  assert.equal((await send(core, reader, 'tree')).accepted, true);
  assert.equal((await send(core, reader, 'edit', ['note.md', 'blocked', 'new', false])).accepted, false);
  assert.equal((await send(core, reader, 'systemCommand', ['echo denied'])).accepted, false);
  assert.equal((await send(core, task('unknown'), 'clone')).accepted, false);

  const workspace = task('workspace');
  const writer = { ...workspace, ...(await send(core, workspace, 'clone')).result };
  assert.equal((await send(core, writer, 'edit', ['note.md', 'allowed', 'new', false])).accepted, true);
  assert.equal((await send(core, writer, 'systemCommand', ['echo denied'])).accepted, false);

  const full = task('full');
  assert.equal((await send(connect(false), full, 'clone')).accepted, false);
  assert.equal((await send(connect(true, false), full, 'clone')).accepted, false);
  const owner = { ...full, ...(await send(core, full, 'clone')).result };
  assert.ok(owner.systemLease);
  const version = await send(core, owner, 'systemCommand', ['git --version']);
  assert.equal(version.result?.exitCode, 0);
  assert.match(version.result?.output ?? '', /^git version /);
  const command = (agent: typeof core, scope: object) => send(agent, scope, 'systemCommand', ['echo access-test']);
  assert.equal((await command(core, owner)).result?.output?.trim(), 'access-test');
  assert.equal((await command(core, { ...owner, systemLease: undefined })).accepted, false);
  assert.equal((await command(connect(true), owner)).accepted, false);
  assert.equal((await command(connect(false), owner)).accepted, false);
});
