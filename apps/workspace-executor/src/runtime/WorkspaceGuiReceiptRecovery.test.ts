import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ActionExecutorCore, type ActionRequest, type ActionResponse } from '@gaia-framework/action-executor-core';
import { PrivateX11Actions } from '../isolated/workload/display/PrivateX11Actions.js';
import { WorkspaceCommandDispatcher } from './WorkspaceCommandDispatcher.js';
import { CommandJournal } from './CommandJournal.js';

test('replacement supervisor returns original GUI input and screenshot receipts without executing again', async context => {
  const root = await mkdtemp(path.join(tmpdir(), 'gaia-gui-original-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const bytes = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(1280, 16);
  bytes.writeUInt32BE(800, 20);
  let effects = 0;
  const adapter = new PrivateX11Actions(() => assert.fail('unexpected failure'), {
    async execute(file) {
      effects++;
      return file === '/usr/bin/import' ? bytes : Buffer.alloc(0);
    }
  });
  const core = new ActionExecutorCore();
  for (const [action, handler] of Object.entries(adapter.handlers())) core.registerAction(action, handler);
  const env = { rootDir: root, permissions: { gui: true } };
  const first = new WorkspaceCommandDispatcher(core, env, new CommandJournal(root));
  const input = { id: 'original-human-epoch-command', action: 'gui_type', payload: { text: 'exact original bytes' } };
  const screenshot = { id: 'original-observation-command', action: 'gui_screenshot', payload: {} };
  const inputResult = await first.execute(input), screenshotResult = await first.execute(screenshot);
  assert.equal(inputResult.success, true);
  assert.equal(screenshotResult.success, true);

  const refusing = { async handleMessage(): Promise<void> { assert.fail('replacement must not dispatch original receipt'); } };
  const replacement = new WorkspaceCommandDispatcher(refusing, env, new CommandJournal(root));
  assert.deepEqual(await replacement.execute(input), inputResult);
  assert.deepEqual(await replacement.execute(screenshot), screenshotResult);
  const receipt = await replacement.execute({ id: 'recovery-query', action: 'command_status', payload: { commandId: input.id } });
  assert.equal((receipt.payload as { status: string }).status, 'completed');
  assert.deepEqual((receipt.payload as { response: ActionResponse }).response, inputResult);
  assert.equal((await replacement.execute({ ...input, payload: { text: 'different bytes' } })).error, 'command_id_conflict');
  assert.equal(effects, 2);
});

test('effect followed by lost terminal persistence stays unknown and never retypes on replacement', async context => {
  const root = await mkdtemp(path.join(tmpdir(), 'gaia-gui-uncertain-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const request: ActionRequest = { id: 'original-uncertain-input', action: 'gui_click', payload: { x: 1, y: 2 } };
  let effects = 0;
  const first = new CommandJournal(root);
  await assert.rejects(first.execute(request, async () => {
    effects++;
    throw new Error('supervisor lost after workload effect');
  }));
  const replacement = new WorkspaceCommandDispatcher({
    async handleMessage() {
      effects++;
      assert.fail('uncertain input must not replay');
    }
  },
    { rootDir: root }, new CommandJournal(root));
  assert.equal((await replacement.execute(request)).error, 'command_outcome_unknown');
  const receipt = await replacement.execute({ id: 'read-original', action: 'command_status', payload: { commandId: request.id } });
  assert.equal((receipt.payload as { status: string }).status, 'outcome_unknown');
  assert.equal(effects, 1);
});

test('supervisor cancellation propagates to GUI process and stores the original cancelled receipt', async context => {
  const root = await mkdtemp(path.join(tmpdir(), 'gaia-gui-cancel-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  let began!: () => void, effects = 0, unavailable = 0;
  const started = new Promise<void>(resolve => { began = resolve; });
  const adapter = new PrivateX11Actions(() => unavailable++, {
    async execute(_file, _args, signal) {
      effects++;
      began();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        if (signal.aborted) reject(signal.reason);
      });
      return Buffer.alloc(0);
    }
  });
  const core = new ActionExecutorCore();
  for (const [action, handler] of Object.entries(adapter.handlers())) core.registerAction(action, handler);
  const env = { rootDir: root, permissions: { gui: true } };
  const dispatcher = new WorkspaceCommandDispatcher(core, env, new CommandJournal(root));
  const request = { id: 'cancelled-original', action: 'gui_type', payload: { text: 'partial input may exist' } };
  const running = dispatcher.execute(request);
  await started;
  dispatcher.abortAll();
  const original = await running;
  assert.equal(original.success, false);
  assert.deepEqual(original.payload, { cancelled: true });
  assert.equal(unavailable, 1);
  const replacement = new WorkspaceCommandDispatcher(core, env, new CommandJournal(root));
  assert.deepEqual(await replacement.execute(request), original);
  assert.equal(effects, 1);
});
