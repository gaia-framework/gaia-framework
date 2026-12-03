import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CommandJournal } from './CommandJournal.js';

test('a partial claim after disk exhaustion stays uncertain across restarts and never repeats the action', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-partial-claim-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const request = { id: 'partially-written', action: 'exec' };
  const file = createHash('sha256').update(request.id).digest('hex') + '.json';
  await writeFile(path.join(directory, file), '{"version":1,');
  const next = new CommandJournal(directory);
  assert.deepEqual(await next.inspect(request.id), { commandId: request.id, status: 'outcome_unknown' });
  const response = await next.execute(request, async () => assert.fail('Uncertain command executed twice'));
  assert.equal(response.error, 'command_outcome_unknown');
});

test('an early GUI status wait observes the original durable result and cannot dispatch a wheel', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-gui-receipt-wait-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const request = { id: '1'.repeat(64), action: 'gui_scroll', payload: { x: 12 } };
  const hash = createHash('sha256').update(JSON.stringify({ action: request.action, payload: request.payload })).digest('hex');
  let release!: () => void, enter!: () => void, barriers = 0, effects = 0, received = false;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const journal = new CommandJournal(directory, { async syncDirectory() { if (++barriers === 2) { enter(); await gate; } } });
  const receipt = journal.inspectGuiReceipt(request.id, hash).then(result => { received = true; return result; });
  const execution = journal.execute(request, async () => { effects++; return { id: request.id, action: request.action, success: true }; });
  await entered;
  const bounded = await journal.inspectGuiReceipt(request.id, hash);
  assert.equal(bounded.status, 'outcome_unknown');
  assert.equal(received, false);
  release();
  assert.equal((await execution).success, true);
  assert.deepEqual(await receipt, { commandId: request.id, requestHash: hash, status: 'completed',
    response: { id: request.id, action: request.action, success: true } });
  assert.equal(effects, 1);
  assert.equal(barriers, 2);
});

test('a bounded GUI waiter leaves a missing or cancelled command untouched and checks its request hash', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-gui-receipt-missing-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const id = '2'.repeat(64), hash = '3'.repeat(64);
  const journal = new CommandJournal(directory, { async syncDirectory() {} });
  assert.equal((await journal.inspectGuiReceipt(id, hash)).status, 'not_found');
  const fenced = journal.inspectGuiReceipt(id, hash);
  await journal.cancelUndeliveredInput(id, hash, 'gui_scroll');
  const result = await fenced;
  assert.equal(result.response?.error, 'gui_input_cancelled_before_execution');
  assert.equal((await journal.inspectGuiReceipt(id, '4'.repeat(64))).requestHash, hash);
});

test('cancelling a missing scroll wins against late delivery without replacing an existing claim', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-wheel-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const journal = new CommandJournal(directory, { async syncDirectory() {} });
  const request = { id: 'a'.repeat(64), action: 'gui_scroll', payload: { x: 2 } };
  const hash = createHash('sha256').update(JSON.stringify({ action: request.action, payload: request.payload })).digest('hex');
  await journal.cancelUndeliveredInput(request.id, hash, request.action);
  const deliver = () => journal.execute(request, async () => assert.fail('Fenced input reached the display'));
  assert.equal((await deliver()).error, 'gui_input_cancelled_before_execution');
  request.id = 'b'.repeat(64);
  const success = { id: request.id, action: request.action, success: true };
  await journal.execute(request, async () => success);
  await journal.cancelUndeliveredInput(request.id, hash, request.action);
  assert.deepEqual(await deliver(), success);
  request.id = 'c'.repeat(64);
  await assert.rejects(journal.execute(request, async () => { throw Error('uncertain'); }));
  await journal.cancelUndeliveredInput(request.id, hash, request.action);
  assert.equal((await journal.inspect(request.id)).status, 'outcome_unknown');
});

test('a fresh GUI command history retains an unrestricted effect across supervisor restarts; a legacy journal stays unknown', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-gui-journal-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const durability = { async syncDirectory() {} };
  const tracked = new CommandJournal(directory, durability);
  await tracked.openGuiActivityHistory();
  assert.equal(await tracked.inspectGuiActivity(), 'settled');
  await tracked.recordUncontainedActivity();
  const restarted = new CommandJournal(directory, durability);
  await restarted.openGuiActivityHistory();
  assert.equal(await restarted.inspectGuiActivity(), 'uncontained_activity');

  const previous = new CommandJournal(path.join(directory, 'legacy'), durability);
  await previous.saveWorkingDirectory('/workspace');
  await previous.openGuiActivityHistory();
  assert.equal(await previous.inspectGuiActivity(), 'activity_history_unavailable');
});

test('a failed claim durability barrier prevents effects and leaves uncertainty for recovery', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-journal-claim-barrier-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const request = { id: 'claim-sync-failure', action: 'exec' }; let effects = 0;
  const journal = new CommandJournal(directory, { async syncDirectory() { throw Error('Injected directory barrier failure'); } });
  await assert.rejects(journal.execute(request, async () => { effects++; return { ...request, success: true }; }), /barrier failure/);
  assert.equal(effects, 0);
  assert.equal((await new CommandJournal(directory).inspect(request.id)).status, 'outcome_unknown');
  assert.equal((await new CommandJournal(directory).execute(request, async () => { effects++; return { ...request, success: true }; })).error, 'command_outcome_unknown');
  assert.equal(effects, 0);
});

test('a failed result durability barrier does not repeat an already committed effect on retry', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-journal-result-barrier-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const request = { id: 'result-sync-failure', action: 'exec' }; let effects = 0, barriers = 0;
  const operation = async () => { effects++; return { ...request, success: true }; };
  const journal = new CommandJournal(directory, { async syncDirectory() { if (++barriers === 2) throw Error('Injected result barrier failure'); } });
  await assert.rejects(journal.execute(request, operation), /result barrier failure/);
  assert.equal(effects, 1);
  assert((await new CommandJournal(directory).execute(request, operation)).success);
  assert.equal(effects, 1);
});

test('completed command results survive a new executor and reject altered arguments', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-command-journal-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const request = { id: '../../command', action: 'write_file', payload: { path: 'a', content: 'b' } };
  const response = { id: request.id, action: request.action, success: true, payload: { written: true } };
  let executions = 0;
  const execute = async () => { executions++; return response; };

  await new CommandJournal(directory).execute(request, execute);
  assert.deepEqual(await new CommandJournal(directory).execute(request, execute), response);
  assert.equal(executions, 1);

  const conflict = await new CommandJournal(directory).execute({ ...request, payload: { path: 'other' } }, execute);
  assert.equal(conflict.error, 'command_id_conflict');
  assert.equal(executions, 1);
});

test('interrupted command is uncertain after restart and is never executed again', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gaia-command-journal-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const request = { id: 'interrupted', action: 'exec', payload: { command: 'external side effect' } };

  await assert.rejects(new CommandJournal(directory).execute(request, async () => {
    throw new Error('simulated interruption after the side effect');
  }));

  const restarted = new CommandJournal(directory);
  const result = await restarted.execute(request, async () => { throw new Error('Must not replay'); });
  assert.equal(result.error, 'command_outcome_unknown');
  assert.equal((await restarted.inspect(request.id)).status, 'outcome_unknown');
});
