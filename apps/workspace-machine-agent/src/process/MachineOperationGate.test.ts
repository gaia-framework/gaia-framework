import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { link, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { operationDigest, type MachineAssignment } from '@gaia-framework/workspace-machine-protocol';
import { OperationJournal } from '../operations/OperationJournal.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { ExclusiveAgentProcessLock } from './ExclusiveAgentProcessLock.js';
import { MachineOperationGate } from './MachineOperationGate.js';
import { MachineHostLockBusyError } from './MachineHostFileLock.js';

const linux = process.platform === 'linux';

async function fixture(run: (gate: MachineOperationGate, state: ProtectedStateDirectory) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'gaia-operation-gate-'));
  const state = new ProtectedStateDirectory(root); await state.initialize();
  let passed = false;
  // These flock/queue cases use an explicit synthetic no-pending port on non-root Linux.
  // The root-owned durable/catalog boundaries have separate isolated maintenance cases.
  try { await run(new MachineOperationGate(state, { assertAbsent: async () => undefined }), state); passed = true; }
  finally {
    if (passed) await rm(root, { recursive: true });
    else console.error(JSON.stringify({ kind: 'machine-operation-gate-failure-retained', directory: root }));
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function request() {
  const assignment: MachineAssignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'gate-owner', assignmentGeneration: 1 };
  const input = { version: 1 as const, id: randomUUID(), kind: 'workspace.observe' as const,
    binding: { ...assignment, workspaceId: randomUUID(), workspaceGeneration: 1 } };
  return { assignment, operation: { ...input, requestDigest: operationDigest(input) } };
}

test('closed admission prevents a new journal receipt or callback effect and suppresses capacity observation', { skip: !linux }, async () => fixture(async (gate, state) => {
  const lease = await gate.acquireMaintenance(), journal = new OperationJournal(state), input = request();
  let effects = 0;
  try {
    assert.deepEqual(await gate.operation(async () => {
      effects++; await journal.accept(input.operation, input.assignment); return { state: 'running' };
    }), { state: 'outcome_unknown', code: 'operation_conflict' });
    await assert.rejects(gate.capacity(async () => { effects++; return 1; }), MachineHostLockBusyError);
    assert.equal(effects, 0); assert.equal(await journal.read(input.operation.id), undefined);
    await assert.rejects(gate.acquireMaintenance(), MachineHostLockBusyError);
  } finally { await lease.release(); }
}));

test('accepted journal and effect remain inside shared admission until the terminal receipt is durable', { skip: !linux }, async () => fixture(async (gate, state) => {
  const journal = new OperationJournal(state), input = request(), entered = deferred(), finish = deferred();
  const pending = gate.operation(async () => {
    const record = await journal.run(input.operation, input.assignment, {
      async start() {
        entered.resolve(); await finish.promise;
        await state.create('effects', 'one.txt', 'one accepted effect'); return 'running';
      },
      async reconcile() { throw new Error('New operation must not reconcile'); },
    });
    return { state: record.state };
  });
  try {
    await entered.promise;
    assert.equal((await journal.read(input.operation.id))?.state, 'accepted');
    await assert.rejects(gate.acquireMaintenance(), MachineHostLockBusyError);
  } finally { finish.resolve(); }
  assert.deepEqual(await pending, { state: 'running' });
  const lease = await gate.acquireMaintenance();
  try {
    assert.equal((await journal.read(input.operation.id))?.state, 'running');
    assert.equal(await state.read('effects', 'one.txt'), 'one accepted effect');
  } finally { await lease.release(); }
}));

test('shared admission permits concurrent operations and protects all queued callbacks', { skip: !linux }, async () => fixture(async gate => {
  const entered = [deferred(), deferred()], finish = [deferred(), deferred()];
  const pending = entered.map((ready, index) => gate.operation(async () => {
    ready.resolve(); await finish[index].promise; return { state: 'stopped' };
  }));
  try {
    await Promise.all(entered.map(item => item.promise));
    await assert.rejects(gate.acquireMaintenance(), MachineHostLockBusyError);
    finish[0].resolve(); await pending[0];
    await assert.rejects(gate.acquireMaintenance(), MachineHostLockBusyError);
  } finally { finish.forEach(item => item.resolve()); await Promise.allSettled(pending); }
  const lease = await gate.acquireMaintenance(); await lease.release();
}));

test('an uncertain operation keeps its original journal outcome and releases only its admission handle', { skip: !linux }, async () => fixture(async (gate, state) => {
  const journal = new OperationJournal(state), input = request();
  await assert.rejects(gate.operation(async () => {
    await journal.run(input.operation, input.assignment, {
      async start() { throw new Error('Lost effect response'); }, async reconcile() { return 'outcome_unknown'; },
    });
    return { state: 'running' };
  }), /Lost effect response/);
  assert.equal((await journal.read(input.operation.id))?.state, 'outcome_unknown');
  const lease = await gate.acquireMaintenance();
  try {
    const original = await state.read('operations', input.operation.id + '.json');
    assert.deepEqual(await gate.operation(async () => { throw new Error('Closed redelivery must not run'); }),
      { state: 'outcome_unknown', code: 'operation_conflict' });
    assert.equal(await state.read('operations', input.operation.id + '.json'), original);
  }
  finally { await lease.release(); }
}));

test('a capacity observation also prevents maintenance until its read completes', { skip: !linux }, async () => fixture(async gate => {
  const entered = deferred(), finish = deferred();
  const pending = gate.capacity(async () => { entered.resolve(); await finish.promise; return { cpuMillis: 1000 }; });
  try { await entered.promise; await assert.rejects(gate.acquireMaintenance(), MachineHostLockBusyError); }
  finally { finish.resolve(); }
  assert.deepEqual(await pending, { cpuMillis: 1000 });
  const lease = await gate.acquireMaintenance(); await lease.release();
}));

test('operation admission does not replace the native and Compose service or release locks', { skip: !linux }, async () => fixture(async (gate, state) => {
  const maintenance = await gate.acquireMaintenance(), agent = await ExclusiveAgentProcessLock.acquire(state);
  const release = await ExclusiveAgentProcessLock.acquire(state, 'release.lock');
  try { await assert.rejects(ExclusiveAgentProcessLock.acquire(state), MachineHostLockBusyError); }
  finally { await release.release(); await agent.release(); await maintenance.release(); }
}));

test('unsafe shared lock aliases refuse rather than masquerading as maintenance rejection', { skip: !linux }, async () => fixture(async (gate, state) => {
  const directory = await state.directory('runtime'), target = join(state.root, 'target'), lock = join(directory, 'operations.lock');
  await writeFile(target, '', { mode: 0o600 });
  for (const alias of [symlink, link]) {
    await alias(target, lock);
    let called = false;
    await assert.rejects(gate.operation(async () => { called = true; return { state: 'running' }; }));
    await assert.rejects(gate.acquireMaintenance()); assert.equal(called, false);
    await rm(lock);
  }
}));

test('actual killed operator releases its cooperative gate without deleting the lock or proving writer shutdown', { skip: !linux, timeout: 15_000 }, async () => fixture(async (gate, state) => {
  const module = new URL('./MachineOperationGate.js', import.meta.url).href;
  const stateModule = new URL('../state/ProtectedStateDirectory.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import {MachineOperationGate} from ${JSON.stringify(module)};
     import {ProtectedStateDirectory} from ${JSON.stringify(stateModule)};
     const lock=await new MachineOperationGate(new ProtectedStateDirectory(${JSON.stringify(state.root)})).acquireMaintenance();
     process.stdout.write('closed');setInterval(()=>{},1000);`], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', bytes => bytes.toString() === 'closed' ? resolve() : reject(new Error('Invalid child readiness')));
      child.once('error', reject); child.once('exit', () => reject(new Error('Operator exited before readiness')));
    });
    assert.deepEqual(await gate.operation(async () => ({ state: 'running' })), { state: 'outcome_unknown', code: 'operation_conflict' });
    const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended;
    assert.equal(child.signalCode, 'SIGKILL');
    assert.equal((await readFile(join(state.root, 'runtime/operations.lock'))).length, 0);
    assert.deepEqual(await gate.operation(async () => ({ state: 'running' })), { state: 'running' });
  } finally {
    if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended; }
  }
}));
