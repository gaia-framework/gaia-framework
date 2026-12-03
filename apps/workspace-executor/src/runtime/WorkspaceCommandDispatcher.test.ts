import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ActionExecutorCore } from '@gaia-framework/action-executor-core';
import { CommandJournal } from './CommandJournal.js';
import { WorkspaceCommandDispatcher } from './WorkspaceCommandDispatcher.js';

test('async execution is claimed before acknowledgment and cancellation records a final result', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-async-command-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const core = new ActionExecutorCore();
  let executions = 0;
  core.registerAction('exec', async (_payload, action) => {
    executions++;
    await new Promise<void>(resolve => action.env.abortSignal?.addEventListener('abort', () => resolve(), { once: true }));
    action.sendResp({ id: action.messageId, action: action.action, success: false, payload: { cancelled: true } });
  });
  const journal = new CommandJournal(directory);
  const dispatcher = new WorkspaceCommandDispatcher(core, { rootDir: directory }, journal);
  const started = await dispatcher.execute({ id: 'command', action: 'exec', payload: { command: 'long job', async: true } });
  assert.deepEqual(started.payload, { commandId: 'command', status: 'running' });
  assert.equal((await journal.inspect('command')).status, 'running');
  const repeated = await dispatcher.execute({ id: 'command', action: 'exec', payload: { command: 'long job', async: true } });
  assert.deepEqual(repeated.payload, started.payload);

  const rejected = await dispatcher.execute({
    id: 'wrong-cancel', action: 'exec_cancel', payload: { commandId: 'command', requestHash: 'different' },
  });
  assert.equal(rejected.error, 'command_id_conflict');
  assert.equal((await journal.inspect('command')).status, 'running');

  await dispatcher.execute({ id: 'cancel', action: 'exec_cancel', payload: { commandId: 'command' } });
  const result = await journal.execute({ id: 'command', action: 'exec', payload: { async: true, command: 'long job' } }, async () => {
    throw new Error('Must not execute again');
  });
  assert.deepEqual(result.payload, { cancelled: true });
  assert.equal(executions, 1);
});

test('legacy callback actions await their response and HTTP callbacks see renewed credentials', async () => {
  const core = new ActionExecutorCore();
  const environment = { rootDir: '.', runToken: 'before' };
  core.registerAction('callback', async (_payload, action) => {
    setTimeout(() => {
      environment.runToken = 'after';
      action.sendResp({ id: action.messageId, action: action.action, success: true, payload: action.env.runToken });
    }, 5);
  });
  const dispatcher = new WorkspaceCommandDispatcher(core, environment);
  assert.equal((await dispatcher.execute({ id: 'one', action: 'callback' })).payload, 'after');
});


test('working directory survives executor replacement without changing on old command replay', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-cwd-command-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const selected = path.join(directory, 'nested');
  await mkdir(selected);
  const core = new ActionExecutorCore();
  core.registerAction('cd', async (_payload, action) => {
    action.env.currentDir = selected;
    action.env.workingDirectory = selected;
    action.sendResp({ id: action.messageId, action: 'cd', success: true, payload: { cwd: selected } });
  });
  const journal = new CommandJournal(path.join(directory, 'state'));
  const first = new WorkspaceCommandDispatcher(core, { rootDir: directory }, journal);
  await first.execute({ id: 'change', action: 'cd', payload: { dirPath: selected } });
  const environment = { rootDir: directory, currentDir: undefined as string | undefined };
  const replacement = new WorkspaceCommandDispatcher(core, environment, new CommandJournal(path.join(directory, 'state')));
  await replacement.restoreWorkingDirectory();
  assert.equal(environment.currentDir, selected);
});

test('control results survive replacement and retain their original observation', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-control-command-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const core = new ActionExecutorCore();
  const journal = new CommandJournal(directory);
  const first = new WorkspaceCommandDispatcher(core, { rootDir: directory }, journal);
  const status = { id: 'observation', action: 'exec_status', payload: { commandId: 'target' } };
  const original = await first.execute(status);
  assert.equal((original.payload as { status: string }).status, 'not_found');
  await journal.execute({ id: 'target', action: 'exec' }, async () => ({ id: 'target', action: 'exec', success: true }));

  const replacement = new WorkspaceCommandDispatcher(core, { rootDir: directory }, new CommandJournal(directory));
  assert.deepEqual(await replacement.execute(status), original);
  const fresh = await replacement.execute({ ...status, id: 'new-observation' });
  assert.equal((fresh.payload as { status: string }).status, 'completed');
  assert.equal((await journal.inspect(status.id)).status, 'completed');
  const self = await replacement.execute({ id: 'self', action: 'exec_cancel', payload: { commandId: 'self' } });
  assert.equal(self.success, false);
});

test('an uncertain cancellation is never replayed against a running command', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-control-command-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const core = new ActionExecutorCore();
  let cancellations = 0;
  core.registerAction('exec', async (_payload, action) => {
    await new Promise<void>(resolve => action.env.abortSignal?.addEventListener('abort', () => {
      cancellations++;
      resolve();
    }, { once: true }));
    action.sendResp({ id: action.messageId, action: action.action, success: true });
  });
  const journal = new CommandJournal(directory);
  const dispatcher = new WorkspaceCommandDispatcher(core, { rootDir: directory }, journal);
  await dispatcher.execute({ id: 'target', action: 'exec', payload: { async: true } });
  const cancellation = { id: 'interrupted-cancel', action: 'exec_cancel', payload: { commandId: 'target' } };
  await assert.rejects(journal.execute(cancellation, async () => { throw new Error('interrupted before recording cancellation'); }));
  const uncertain = await dispatcher.execute(cancellation);
  assert.equal(uncertain.error, 'command_outcome_unknown');
  assert.equal(cancellations, 0);
  assert.equal((await journal.inspect('target')).status, 'running');
  await dispatcher.execute({ ...cancellation, id: 'explicit-new-cancel' });
  assert.equal(cancellations, 1);
});

test('missing or renamed saved working directories recover at the workspace root', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-cwd-fallback-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const journal = new CommandJournal(path.join(directory, 'state'));
  const selected = path.join(directory, 'project');
  await mkdir(selected);
  await journal.saveWorkingDirectory(selected);
  await rename(selected, `${selected}-renamed`);
  const environment = { rootDir: directory, currentDir: undefined as string | undefined };
  await new WorkspaceCommandDispatcher(new ActionExecutorCore(), environment, journal).restoreWorkingDirectory();
  assert.equal(environment.currentDir, await realpath(directory));
  assert.equal(await journal.loadWorkingDirectory(), path.resolve(directory));

  await writeFile(selected, 'parent is now a file');
  await journal.saveWorkingDirectory(path.join(selected, 'nested'));
  await new WorkspaceCommandDispatcher(new ActionExecutorCore(), environment, journal).restoreWorkingDirectory();
  assert.equal(environment.currentDir, await realpath(directory));
});

test('saved working directories reject symlink escapes and support links within storage', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-cwd-links-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'workspace');
  const inside = path.join(root, 'project');
  const outside = path.join(directory, 'outside');
  const link = path.join(root, 'selected');
  await mkdir(inside, { recursive: true });
  await mkdir(outside);
  await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  const journal = new CommandJournal(path.join(directory, 'state'));
  await journal.saveWorkingDirectory(link);
  const environment = { rootDir: root, currentDir: undefined as string | undefined };
  const dispatcher = new WorkspaceCommandDispatcher(new ActionExecutorCore(), environment, journal);
  await assert.rejects(dispatcher.restoreWorkingDirectory(), /outside its storage root/);
  assert.equal(environment.currentDir, undefined);
  await rm(link);
  await symlink(inside, link, process.platform === 'win32' ? 'junction' : 'dir');
  await dispatcher.restoreWorkingDirectory();
  assert.equal(environment.currentDir, await realpath(inside));

  await journal.saveWorkingDirectory(path.join(outside, 'nonexistent'));
  await assert.rejects(dispatcher.restoreWorkingDirectory(), /outside its storage root/);
});

test('working directory recovery propagates permissions and journal corruption', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-cwd-invalid-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const journal = new CommandJournal(path.join(directory, 'state'));
  await journal.saveWorkingDirectory(directory);
  await writeFile(path.join(directory, 'state', 'working-directory.json'), '{}');
  const dispatcher = new WorkspaceCommandDispatcher(new ActionExecutorCore(), { rootDir: directory }, journal);
  await assert.rejects(dispatcher.restoreWorkingDirectory(), /Invalid saved workspace directory/);
  journal.loadWorkingDirectory = async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
  await assert.rejects(dispatcher.restoreWorkingDirectory(), { code: 'EACCES' });
});

test('completed asynchronous replay keeps its command ID and recorded response', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-async-result-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const request = { id: 'completed-async', action: 'exec', payload: { async: true, command: 'echo finished' } };
  const response = { id: request.id, action: request.action, success: true, payload: { stdout: 'finished' } };
  const journal = new CommandJournal(directory);
  await journal.execute(request, async () => response);
  const dispatcher = new WorkspaceCommandDispatcher(new ActionExecutorCore(), { rootDir: directory }, new CommandJournal(directory));
  const replay = await dispatcher.execute(request);
  assert.deepEqual(replay.payload, { commandId: request.id, status: 'completed', response });
});
