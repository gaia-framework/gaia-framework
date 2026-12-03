import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { operationDigest, type MachineAssignment, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { OperationJournal } from './OperationJournal.js';

const assignment: MachineAssignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 };
function request(): MachineOperation {
  const body = { version: 1 as const, id: randomUUID(), kind: 'workspace.observe' as const,
    binding: { ...assignment, workspaceId: randomUUID(), workspaceGeneration: 1 } };
  return { ...body, requestDigest: operationDigest(body) };
}

test('persists acceptance before a result and reconciles duplicates after restart without replacing their identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-journal-'));
  try {
    const state = new ProtectedStateDirectory(directory); await state.initialize();
    const journal = new OperationJournal(state), operation = request();
    const [one, two] = await Promise.all([journal.accept(operation, assignment), journal.accept(operation, assignment)]);
    assert.deepEqual(one, two); assert.equal(one.state, 'accepted');
    const restarted = new OperationJournal(new ProtectedStateDirectory(directory));
    assert.deepEqual(await restarted.accept(operation, assignment), one);
    await restarted.observe(operation, 'outcome_unknown');
    await assert.rejects(restarted.observe(operation, 'running'), /sealed/);
    assert.equal((await restarted.accept(operation, assignment)).state, 'outcome_unknown');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('refuses stale assignments, another owner, conflicting digests and malformed stored receipts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-journal-'));
  try {
    const state = new ProtectedStateDirectory(directory); await state.initialize();
    const journal = new OperationJournal(state), operation = request();
    await assert.rejects(journal.accept(operation, { ...assignment, userId: 'other' }), /binding_conflict/);
    await assert.rejects(journal.accept(operation, { ...assignment, assignmentGeneration: 2 }), /stale_generation/);
    await journal.accept(operation, assignment);
    const { requestDigest: _, ...changed } = { ...operation, kind: 'workspace.stop' as const };
    await assert.rejects(journal.accept({ ...changed, requestDigest: operationDigest(changed) }, assignment), /id_conflict/);
    await assert.rejects(journal.accept({ ...operation, requestDigest: 'f'.repeat(64) }, assignment), /digest_conflict/);
    const file = join(directory, 'operations', `${operation.id}.json`);
    assert(!((await readFile(file, 'utf8')).includes('credentials')));
    await writeFile(file, '{');
    await assert.rejects(journal.accept(operation, assignment));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('serializes competing observations and rejects traversal through state identities', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-journal-'));
  try {
    const state = new ProtectedStateDirectory(directory); await state.initialize();
    const journal = new OperationJournal(state), operation = request();
    await journal.accept(operation, assignment);
    const outcomes = await Promise.allSettled([journal.observe(operation, 'running'), journal.observe(operation, 'deleted')]);
    assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
    assert.equal((await journal.read(operation.id))?.state, 'running');
    await assert.rejects(state.read('operations', '../../private'), /Invalid/);
    await assert.rejects(state.read('../keys', 'private.key'), /Invalid/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a malformed or empty retained record is reported as invalid state', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-journal-'));
  try {
    const state = new ProtectedStateDirectory(directory);
    await state.initialize();
    const journal = new OperationJournal(state);
    const operation = request();
    const accepted = await journal.accept(operation, assignment);
    const filename = operation.id + '.json';

    await state.replace('operations', filename, JSON.stringify({ ...accepted, state: ['running'] }));
    await assert.rejects(journal.read(operation.id), /Invalid operation state/);

    await state.replace('operations', filename, JSON.stringify({ ...accepted, code: 'unknown_code' }));
    await assert.rejects(journal.read(operation.id));

    await state.replace('operations', filename, '');
    await assert.rejects(journal.read(operation.id), SyntaxError);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('reconciles an accepted operation after restart and never calls its start action again', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-journal-'));
  try {
    const state = new ProtectedStateDirectory(directory); await state.initialize();
    const operation = request();
    await new OperationJournal(state).accept(operation, assignment);
    const restarted = new OperationJournal(state);
    let starts = 0, reconciliations = 0;
    const handler = {
      async start() { starts++; return 'running' as const; },
      async reconcile() { reconciliations++; return 'outcome_unknown' as const; },
    };
    const result = await restarted.run(operation, assignment, handler);
    assert.equal(result.state, 'outcome_unknown'); assert.equal(starts, 0); assert.equal(reconciliations, 1);
    await restarted.run(operation, assignment, handler);
    assert.equal(starts, 0); assert.equal(reconciliations, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('deduplicates concurrent execution and seals a failed action as unknown', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-journal-'));
  try {
    const state = new ProtectedStateDirectory(directory); await state.initialize();
    const journal = new OperationJournal(state), operation = request();
    let starts = 0;
    const handler = { async start() { starts++; throw new Error('Response lost'); }, async reconcile() { return 'outcome_unknown' as const; } };
    const results = await Promise.allSettled([journal.run(operation, assignment, handler), journal.run(operation, assignment, handler)]);
    assert.equal(starts, 1); assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal((await journal.read(operation.id))?.state, 'outcome_unknown');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
