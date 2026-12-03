import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { MachineMaintenanceCoordinator, type MachineMaintenancePlatform, type MaintenanceLedger } from './MachineMaintenanceCoordinator.js';
import { createMaintenanceIntent, maintenanceServiceUnit, parseMaintenanceIntent, type MachineMaintenanceRequest } from './MachineMaintenanceIntent.js';

function request(): MachineMaintenanceRequest {
  return { action: 'upgrade', installationId: randomUUID(), expectedSelectionSha256: '1'.repeat(64),
    target: { version: 1, releaseId: randomUUID(), manifestSha256: '2'.repeat(64) } };
}

/** Synthetic service ports, never evidence of actual systemd/Docker/SQL qualification. */
function fixture(failure?: string) {
  const events: string[] = []; let pending = false;
  const step = async (name: string) => { events.push(name); if (name === failure) throw new Error('Injected boundary failure'); };
  const lease = (name: string) => ({ async release() { await step(name + ':release'); } });
  const platform: MachineMaintenancePlatform = {
    async acquireCoordinator() { await step('coordinator'); return lease('coordinator'); },
    async closeAdmission() { await step('admission'); return lease('admission'); },
    async verify() { await step('verify'); }, async assertIdle() { await step('idle'); },
    async stopAndConfirm() { await step('stop'); },
    async acquireOfflineLocks() { await step('offline'); return lease('offline'); },
    async select() { await step('select'); return '3'.repeat(64); },
    async startAndConfirm(_intent, selectionSha256) {
      await step('start'); return { selectionSha256, invocationId: '4'.repeat(32), pid: 1234 };
    },
    async assertAuthenticated() { await step('authenticated'); },
  };
  const ledger: MaintenanceLedger = {
    async assertAbsent() { await step('absent'); if (pending) throw new Error('Previous attempt remains pending'); },
    async prepare() { await step('prepare'); pending = true; },
    async authorizeStart() { await step('ticket'); },
    async complete() { await step('complete'); pending = false; },
  };

  return { events, platform, ledger, pending: () => pending, coordinator: new MachineMaintenanceCoordinator(platform, ledger) };
}

test('maintenance rejects injected paths, caller operation IDs, malformed digests and unknown actions before effects', async () => {
  const intent = createMaintenanceIntent(request());
  assert.equal(maintenanceServiceUnit(intent.installationId), 'gaia-workspace-machine-agent-verified@' + intent.installationId + '.service');
  for (const extra of [{ path: '/tmp/other' }, { service: 'unrelated.service' }, { operationId: '../escape' },
    { action: 'recover' }, { expectedSelectionSha256: 'bad' }, { target: { ...intent.target, args: ['--anything'] } }]) {
    assert.throws(() => parseMaintenanceIntent(JSON.stringify({ ...intent, ...extra })));
  }
  const f = fixture();
  await assert.rejects(f.coordinator.execute({ ...request(), expectedSelectionSha256: 'bad' }));
  assert.deepEqual(f.events, []);
});

test('coordinator prepares before stop, rechecks idle and selection offline, and authenticates before clearing durable admission', async () => {
  const f = fixture(), result = await f.coordinator.execute(request());
  assert.deepEqual(f.events, ['coordinator', 'absent', 'admission', 'verify', 'idle', 'prepare', 'stop', 'offline',
    'verify', 'idle', 'select', 'ticket', 'offline:release', 'start', 'authenticated', 'complete', 'admission:release', 'coordinator:release']);
  assert.equal(result.pid, 1234); assert.equal(f.pending(), false);
  assert.match(result.operationId, /^[a-f0-9-]{36}$/);
});

test('activation, explicit rollback and upgrade are distinct operator requests, each with a fresh intent identity', async () => {
  const ids = new Set<string>();
  for (const action of ['activate', 'upgrade', 'rollback'] as const) {
    ids.add((await fixture().coordinator.execute({ ...request(), action })).operationId);
  }
  assert.equal(ids.size, 3);
});

for (const boundary of ['admission', 'verify', 'idle']) {
  test('preparation is absent when ' + boundary + ' refuses', async () => {
    const f = fixture(boundary); await assert.rejects(f.coordinator.execute(request()));
    assert.equal(f.pending(), false); assert.equal(f.events.includes('stop'), false);
    assert.equal(f.events.at(-1), 'coordinator:release');
  });
}

for (const boundary of ['stop', 'offline', 'select', 'ticket', 'start', 'authenticated', 'complete']) {
  test('failure at ' + boundary + ' retains pending admission and refuses a second attempt without automatic recovery', async () => {
    const f = fixture(boundary); await assert.rejects(f.coordinator.execute(request()));
    assert.equal(f.pending(), true);
    const first = [...f.events]; await assert.rejects(f.coordinator.execute(request()), /Previous attempt remains pending/);
    assert.deepEqual(f.events.slice(first.length), ['coordinator', 'absent', 'coordinator:release']);
    assert.equal(first.at(-2), 'admission:release'); assert.equal(first.at(-1), 'coordinator:release');
    assert.equal(first.filter(name => name === 'stop').length, 1);
  });
}

test('revalidation failure after drain leaves intent and never changes selection or starts another service', async () => {
  const f = fixture(), original = f.platform.verify; let calls = 0;
  f.platform.verify = async intent => { if (++calls === 2) throw new Error('Selection changed during drain'); await original(intent); };
  await assert.rejects(f.coordinator.execute(request()), /Selection changed/);
  assert.equal(f.pending(), true); assert.equal(f.events.includes('select'), false); assert.equal(f.events.includes('start'), false);
  assert.equal(f.events.includes('offline:release'), true);
});

test('a startup for different selection cannot authenticate or complete the transaction', async () => {
  const f = fixture();
  f.platform.startAndConfirm = async () => ({ selectionSha256: '5'.repeat(64), invocationId: '4'.repeat(32), pid: 1234 });
  await assert.rejects(f.coordinator.execute(request()), /selection changed/);
  assert.equal(f.pending(), true); assert.equal(f.events.includes('authenticated'), false); assert.equal(f.events.includes('complete'), false);
});
