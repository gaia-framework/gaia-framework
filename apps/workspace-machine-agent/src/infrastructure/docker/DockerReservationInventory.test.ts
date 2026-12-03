import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import type Docker from 'dockerode';
import { DockerWorkspaceRuntime } from './DockerWorkspaceRuntime.js';
import { DockerMachinePreflight } from './DockerMachinePreflight.js';
import { ManagedWorkspaceStorage } from '../../storage/ManagedWorkspaceStorage.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import type { ManagedWorkspace } from '../../workspaces/WorkspaceLifecycleContracts.js';

function fixture() {
  const image = `sha256:${'a'.repeat(64)}`, imageId = `sha256:${'b'.repeat(64)}`;
  const record: ManagedWorkspace = { binding: { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1,
    workspaceId: randomUUID(), workspaceGeneration: 1 }, spec: { supervisorImage: image, workloadImage: image,
    gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 }, operationId: randomUUID(), state: 'running', updatedAt: '2026-10-26T00:00:00.000Z' };
  const labels = (role: string) => ({ 'gaia.machine.id': record.binding.machineId, 'gaia.computer.id': record.binding.computerId,
    'gaia.workspace.id': record.binding.workspaceId, 'gaia.workspace.generation': '1', 'gaia.machine.assignment': '1',
    'gaia.workspace.role': role, 'gaia.owner.hash': createHash('sha256').update('owner').digest('hex') });
  const id = (role: string) => (role === 'supervisor' ? '1' : '2').repeat(64);
  const entry = (role: string) => ({ Id: id(role), Labels: labels(role) });
  const inspection = (role: string) => ({ Id: id(role), Image: imageId, Config: { Image: image, Labels: labels(role) },
    HostConfig: { NanoCpus: 500_000_000, Memory: 268_435_456 },
    State: { Running: true, Restarting: false, Paused: false, Pid: role === 'supervisor' ? 101 : 102 } });
  let lists = 0, diskChecks = 0;
  const control: { list?: (pass: number) => ReturnType<typeof entry>[];
    inspect?: (role: string, value: ReturnType<typeof inspection>) => ReturnType<typeof inspection>;
    error?: Error } = {};
  const docker = {
    async listContainers(options: unknown) {
      assert.deepEqual(options, { all: true, filters: { label: [`gaia.machine.id=${record.binding.machineId}`] } });
      if (control.error) throw control.error;
      lists++; return control.list?.(lists) ?? [entry('supervisor'), entry('workload')];
    },
    getContainer(name: string) {
      const role = name.endsWith('-supervisor') ? 'supervisor' : 'workload';
      assert.equal(name, `gaia-machine-${record.binding.machineId.slice(0, 8)}-${record.binding.workspaceId}-1-${role}`);
      return { async inspect() { return control.inspect?.(role, inspection(role)) ?? inspection(role); } };
    },
    getImage(reference: string) { assert.equal(reference, image); return { async inspect() { return { Id: imageId }; } }; },
  } as unknown as Docker;
  const disk = { async verify(): Promise<never> { throw new Error('No real retained disk port allowed in this fixture'); } };
  const storage = new ManagedWorkspaceStorage(disk); storage.verify = async () => { diskChecks++; };
  const preflight = new DockerMachinePreflight(docker, disk, { architecture: 'linux/amd64', allowed: { supervisor: [image], workload: [image] } });
  const runtime = new DockerWorkspaceRuntime(docker, preflight, storage,
    new ProtectedStateDirectory('/synthetic-state-not-initialized'), { machineId: record.binding.machineId });

  return { runtime, record, control, entry, lists: () => lists, diskChecks: () => diskChecks };
}

test('actual Docker observation validates two identical namespaces and returns immutable scoped rows', async () => {
  const f = fixture(), observed = await f.runtime.observeReservationInventory([f.record]);
  assert.equal(f.lists(), 2); assert.equal(f.diskChecks(), 1);
  assert.equal(observed.kind, 'machine-labelled-docker-containers'); assert.equal(observed.completeHostInventory, false);
  assert.equal(observed.machineId, f.record.binding.machineId); assert.equal(observed.containers.length, 2);
  assert.equal(observed.containers[0].nanoCpus, 500_000_000); assert.equal(observed.containers[0].memoryBytes, 268_435_456);
  assert(Object.isFrozen(observed)); assert(Object.isFrozen(observed.containers)); assert(Object.isFrozen(observed.containers[0]));
});

test('container limits differing from charged reservation refuse the actual observation', async () => {
  const f = fixture(); f.control.inspect = (_role, value) => ({ ...value, HostConfig: { ...value.HostConfig, Memory: 1 } });
  await assert.rejects(f.runtime.observeReservationInventory([f.record]), /limits or state differs/);
});

test('container namespace changing between the two actual passes refuses observation', async () => {
  const f = fixture(); f.control.list = pass => pass === 1 ? [f.entry('supervisor'), f.entry('workload')] : [f.entry('supervisor')];
  await assert.rejects(f.runtime.observeReservationInventory([f.record]), /inventory changed during observation/);
});

test('a labelled resource with no reservation cannot be interpreted as free capacity', async () => {
  const f = fixture(); await assert.rejects(f.runtime.observeReservationInventory([]), /Unaccounted reservation resource/);
});

test('stopped ledger state cannot explain an extant physical writer', async () => {
  const f = fixture(); await assert.rejects(f.runtime.observeReservationInventory([{ ...f.record, state: 'stopped' }]), /Unaccounted reservation resource/);
});

test('foreign-machine reservation refuses before a Docker namespace lookup', async () => {
  const f = fixture();
  await assert.rejects(f.runtime.observeReservationInventory([{ ...f.record, binding: { ...f.record.binding, machineId: randomUUID() } }]), /identity differs/);
  assert.equal(f.lists(), 0);
});

test('duplicate resource roles cannot be counted as an exact managed inventory', async () => {
  const f = fixture(); f.control.list = () => [f.entry('supervisor'), f.entry('supervisor')];
  await assert.rejects(f.runtime.observeReservationInventory([f.record]), /Duplicate reservation resource role/);
});

test('resource identity changing between list and owner-validated inspect refuses', async () => {
  const f = fixture(); f.control.list = () => [{ ...f.entry('supervisor'), Id: '3'.repeat(64) }];
  await assert.rejects(f.runtime.observeReservationInventory([f.record]), /resource identity changed/);
});

test('actual Docker read failure propagates rather than producing an empty inventory', async () => {
  const f = fixture(), failure = new Error('synthetic Docker observation failure'); f.control.error = failure;
  await assert.rejects(f.runtime.observeReservationInventory([f.record]), error => error === failure);
});
