import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

// Qualification only: synthetic state and file effects, no Docker or control-plane access.
assert.equal(process.env.GAIA_RUN_MACHINE_OPERATION_GATE_ACCEPTANCE, 'true');
assert.equal(process.platform, 'linux');
assert.equal(process.getuid?.(), 0);
assert.equal(process.versions.node.split('.')[0], '24');
const [attempt] = process.argv.slice(2);
assert.equal(process.argv.length, 3);
assert.match(attempt, /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const root = '/var/lib/gaia-operation-gate-qualification/' + attempt;
await mkdir(root, { mode: 0o700 }); // Exclusive: never resume an earlier qualification.
const modules = '/opt/gaia/operation-gate-qualification/' + attempt + '/payload/gaia/';
const { ProtectedStateDirectory } = await import(
  modules + 'apps/workspace-machine-agent/dist/state/ProtectedStateDirectory.js'
);
const { MachineOperationGate } = await import(
  modules + 'apps/workspace-machine-agent/dist/process/MachineOperationGate.js'
);
const { MachineHostLockBusyError } = await import(
  modules + 'apps/workspace-machine-agent/dist/process/MachineHostFileLock.js'
);
const { OperationJournal } = await import(
  modules + 'apps/workspace-machine-agent/dist/operations/OperationJournal.js'
);
const { ProtectedWorkspaceStore } = await import(
  modules + 'apps/workspace-machine-agent/dist/workspaces/ProtectedWorkspaceStore.js'
);
const { MachineWorkspaceLifecycle } = await import(
  modules + 'apps/workspace-machine-agent/dist/workspaces/MachineWorkspaceLifecycle.js'
);
const { operationDigest } = await import(modules + 'packages/workspace-machine-protocol/dist/index.js');
const state = new ProtectedStateDirectory(root + '/state');
await state.initialize();
const gate = new MachineOperationGate(new ProtectedStateDirectory(root + '/locks'));
const journal = new OperationJournal(state),
  store = new ProtectedWorkspaceStore(state);
const assignment = {
  machineId: randomUUID(),
  computerId: randomUUID(),
  userId: 'synthetic-gate-owner',
  assignmentGeneration: 1,
};
const entered = [deferred(), deferred()],
  finish = [deferred(), deferred()],
  queued = deferred();
let effects = 0;
const runtime = {
  async verifyReservations() {},
  async preflight() {},
  async ensure(workspace: { binding: { workspaceId: string } }) {
    const index = effects++;
    entered[index].resolve();
    await finish[index].promise;
    assert(await state.create('effects', workspace.binding.workspaceId + '.txt', 'one effect'));
  },
  observe() {
    return Promise.resolve('running');
  },
  async stop() {
    throw new Error('Qualification must not stop workspace writers');
  },
  async delete() {
    throw new Error('Qualification must not delete workspaces');
  },
  async stopUnallocated() {
    throw new Error('Unexpected stop');
  },
  async deleteUnallocated() {
    throw new Error('Unexpected delete');
  },
};
const lifecycle = new MachineWorkspaceLifecycle(journal, store, runtime, {
  cpuMillis: 2000,
  memoryBytes: 1073741824,
});
const operations = [request(), request()];
const first = gate.operation(() => lifecycle.execute(operations[0], assignment, authority(operations[0])));
await entered[0].promise;
const second = gate.operation(() => {
  queued.resolve();
  return lifecycle.execute(operations[1], assignment, authority(operations[1]));
});
try {
  await queued.promise;
  assert.equal((await journal.read(operations[0].id)).state, 'accepted');
  assert.equal(await journal.read(operations[1].id), undefined);
  await assert.rejects(gate.acquireMaintenance(), MachineHostLockBusyError);
  finish[0].resolve();
  assert.equal((await first).state, 'running');
  await entered[1].promise;
  await assert.rejects(gate.acquireMaintenance(), MachineHostLockBusyError);
} finally {
  finish.forEach((item) => item.resolve());
  await Promise.allSettled([first, second]);
}
assert.equal((await second).state, 'running');
const original = await Promise.all(
  operations.map((operation) => state.read('operations', operation.id + '.json')),
);
const maintenance = await gate.acquireMaintenance();
try {
  assert.deepEqual(
    await gate.operation(() => lifecycle.execute(operations[0], assignment, authority(operations[0]))),
    { state: 'outcome_unknown', code: 'operation_conflict' },
  );
  await assert.rejects(
    gate.capacity(() => lifecycle.available()),
    MachineHostLockBusyError,
  );
  assert.equal(effects, 2);
  assert.deepEqual(
    await Promise.all(operations.map((operation) => state.read('operations', operation.id + '.json'))),
    original,
  );
  assert((await store.list()).every((record: { state: string }) => record.state === 'running'));
} finally {
  await maintenance.release();
}
assert.equal(
  (await gate.operation(() => lifecycle.execute(operations[0], assignment, authority(operations[0])))).state,
  'running',
);
assert.equal(effects, 2);
await Promise.all(
  operations.map(async (operation) => {
    const [effect, record] = await Promise.all([
      readFile(root + '/state/effects/' + operation.binding.workspaceId + '.txt', 'utf8'),
      journal.read(operation.id),
    ]);
    assert.equal(effect, 'one effect');
    assert.equal(record.state, 'running');
  }),
);
const receipt = {
  status: 'PASS_ACTUAL_LIFECYCLE_QUEUE_AND_HOST_GATE',
  attempt,
  pid: process.pid,
  uid: process.getuid?.(),
  operations: operations.map((operation) => ({ id: operation.id, workspaceId: operation.binding.workspaceId })),
  effects,
  queuedBeforeJournal: true,
  busyWhileBothCallbacks: true,
  closedRedeliveryOutcomeUnknown: true,
  priorReceiptBytesUnchanged: true,
  openRedeliveryNoExtraEffect: true,
  syntheticFileEffectsOnly: true,
  workspaceRecordsStillRunning: true,
  noWriterFenceClaim: true,
  noServiceMaintenanceClaim: true,
};
await writeFile(root + '/receipt.json', JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify(receipt));

function deferred() {
  return Promise.withResolvers<void>();
}

function request() {
  const operation = {
    version: 1,
    id: randomUUID(),
    kind: 'workspace.ensure',
    binding: { ...assignment, workspaceId: randomUUID(), workspaceGeneration: 1 },
    spec: {
      supervisorImage: 'sha256:' + 'a'.repeat(64),
      workloadImage: 'sha256:' + 'a'.repeat(64),
      gui: false,
      cpuMillis: 1000,
      memoryBytes: 536870912,
    },
  };
  return { ...operation, requestDigest: operationDigest(operation) };
}

function authority(operation: ReturnType<typeof request>) {
  return {
    workspaceId: operation.binding.workspaceId,
    generation: 1,
    token: 'synthetic-token'.repeat(4),
    refreshToken: 'synthetic-refresh'.repeat(4),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    httpUrl: 'https://qualification.invalid',
    websocketUrl: 'wss://qualification.invalid/runner',
  };
}
