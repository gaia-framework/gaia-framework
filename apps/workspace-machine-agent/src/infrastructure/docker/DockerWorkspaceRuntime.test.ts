import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Docker from 'dockerode';
import { GUI_SECCOMP_PROFILE_SHA256, guiWorkloadSecurityOptions } from './GuiSeccompProfile.js';
import { DockerWorkspaceRuntime } from './DockerWorkspaceRuntime.js';
import { DockerMachinePreflight } from './DockerMachinePreflight.js';
import { ManagedWorkspaceStorage } from '../../storage/ManagedWorkspaceStorage.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import type { ManagedWorkspace } from '../../workspaces/WorkspaceLifecycleContracts.js';

async function fixture(action: (runtime: DockerWorkspaceRuntime, record: ManagedWorkspace, state: string, deleted: () => number) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-machine-writer-inventory-'));
  let passed = false, deleted = 0;
  try {
    const state = new ProtectedStateDirectory(directory); await state.initialize();
    const image = `sha256:${'a'.repeat(64)}`, machineId = randomUUID();
    const record: ManagedWorkspace = { binding: { machineId, computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1,
      workspaceId: randomUUID(), workspaceGeneration: 1 }, spec: { supervisorImage: image, workloadImage: image, gui: false,
      cpuMillis: 1000, memoryBytes: 536_870_912 }, operationId: randomUUID(), state: 'running', updatedAt: new Date().toISOString() };
    const docker = new Docker();
    docker.getContainer = () => ({ async inspect() { throw Object.assign(new Error('Missing expected generation resource'), { statusCode: 404 }); } } as unknown as Docker.Container);
    docker.listContainers = async () => [{ Id: 'unaccounted-writer', Names: ['/unaccounted-writer'], Image: image, ImageID: image,
      Command: 'fixture', Created: 0, Ports: [], Labels: { 'gaia.workspace.id': record.binding.workspaceId }, State: 'running', Status: 'Up',
      HostConfig: { NetworkMode: 'none' }, NetworkSettings: { Networks: {} }, Mounts: [] }];
    const disk = { async verify(): Promise<never> { throw new Error('Unit fixture must not access a real disk'); } };
    const storage = new ManagedWorkspaceStorage(disk); storage.verify = async () => {};
    storage.delete = async () => { deleted++; };
    const preflight = new DockerMachinePreflight(docker, disk, { architecture: 'linux/amd64', allowed: { supervisor: [image], workload: [image] } });
    await action(new DockerWorkspaceRuntime(docker, preflight, storage, state, { machineId }), record, directory, () => deleted);
    passed = true;
  } finally {
    if (passed) await rm(directory, { recursive: true });
    else console.log(JSON.stringify({ kind: 'machine-writer-inventory-unit-failure', directory, retained: true }));
  }
}

test('does not publish a stopped-writer receipt when an unaccounted workspace resource remains', async () => fixture(async (runtime, record, directory) => {
  await assert.rejects(runtime.stop(record), /Existing workspace resources/);
  await assert.rejects(stat(join(directory, 'fences', `${record.binding.workspaceId}-1.json`)), { code: 'ENOENT' });
}));

test('does not delete retained storage when an unaccounted workspace resource remains', async () => fixture(async (runtime, record, _directory, deleted) => {
  await assert.rejects(runtime.delete(record), /Existing workspace resources/);
  assert.equal(deleted(), 0);
}));

// These unit controls stop at the actual create request. They never call a Docker transport.
function createSpecificationFixture(gui: boolean, qualified = false, resources: Partial<Pick<ManagedWorkspace['spec'], 'cpuMillis' | 'memoryBytes'>> = {}) {
  const root = join(tmpdir(), `gaia-create-spec-no-io-${randomUUID()}`);
  const image = `sha256:${'a'.repeat(64)}`, machineId = randomUUID();
  const record: ManagedWorkspace = { binding: { machineId, computerId: randomUUID(), userId: 'unit-owner', assignmentGeneration: 1,
    workspaceId: randomUUID(), workspaceGeneration: 3 }, spec: { supervisorImage: image, workloadImage: image, gui,
    cpuMillis: 1000, memoryBytes: gui ? 2 * 1024 ** 3 : 536_870_912, ...resources }, operationId: randomUUID(), state: 'provisioning', updatedAt: new Date().toISOString() };
  const paths = { root, files: join(root, 'files'), home: join(root, 'home'), state: join(root, 'supervisor'),
    socket: join(root, 'socket-3'), ca: join(root, 'ca.pem'), egress: join(root, 'egress-3') };
  const authority = { workspaceId: record.binding.workspaceId, generation: record.binding.workspaceGeneration,
    token: 'UNIT_ONLY_UNUSED_RUN_TOKEN', refreshToken: 'UNIT_ONLY_UNUSED_REFRESH_TOKEN',
    expiresAt: new Date(Date.now() + 60_000).toISOString(), httpUrl: 'https://unit.invalid', websocketUrl: 'wss://unit.invalid/runner' };
  const boundary = new Error('UNIT_CAPTURED_CREATE_SPECIFICATION_ONLY');
  let createCalls = 0, diskCalls = 0, storageCalls = 0, captured: Docker.ContainerCreateOptions | undefined;
  const docker = new Docker();
  docker.listContainers = async () => [];
  const originalContainer = docker.getContainer.bind(docker);
  docker.getContainer = id => {
    const container = originalContainer(id);
    container.inspect = async () => { throw Object.assign(new Error('Unit expected absence'), { statusCode: 404 }); };
    return container;
  };
  docker.createContainer = async options => { createCalls++; captured = options; throw boundary; };
  // Explicit controlled observations exercise the real preflight; they never represent a native disk/daemon.
  const disk = { async verify() {
    diskCalls++; if (!gui || !qualified) throw new Error('Unqualified unit fixture must not observe a disk');
    return { mountpoint: root, filesystemUuid: '11111111-1111-4111-8111-111111111111', mountId: 1, device: 'unit-device',
      availableBytes: 1_073_741_824n, observedAt: new Date().toISOString() };
  } };
  const storage = new ManagedWorkspaceStorage(disk);
  storage.prepare = async () => { storageCalls++; return paths; };
  const guiDelivery = gui && qualified ? { version: 1 as const, architecture: 'linux/amd64' as const,
    supervisorImage: image, workloadImage: image, destinations: [] } : undefined;
  const observations = {
    async info() { return { ID: 'UNIT_CONTROLLED_DAEMON', OSType: 'linux', Architecture: 'amd64', NCPU: 2, MemTotal: 4 * 1024 ** 3 }; },
    async version() { return { ApiVersion: '1.45', Version: 'unit-fixture-only' }; },
    getImage(reference: string) {
      assert.equal(reference, image);
      return { async inspect() { return { Id: image, Os: 'linux', Architecture: 'amd64',
        Config: { Labels: { 'org.gaia.gui-delivery.version': '1' } } }; } };
    },
  };
  const preflight = new DockerMachinePreflight(observations, disk, { architecture: 'linux/amd64', allowed: { supervisor: [image], workload: [image] } }, guiDelivery);
  const runtime = new DockerWorkspaceRuntime(docker, preflight, storage, new ProtectedStateDirectory(join(root, 'agent-state')), { machineId, guiDelivery });

  return { runtime, record, paths, counts: () => ({ createCalls, diskCalls }), storageCalls: () => storageCalls,
    attempt: () => runtime.ensure(record, authority),
    capture: async () => {
      await assert.rejects(runtime.ensure(record, authority), error => error === boundary);
      assert(captured); assert.equal(createCalls, 1); assert.equal(diskCalls, gui && qualified ? 1 : 0);
      return captured;
    } };
}

test('GUI create request declares the existing workload flags and only its owned volatile display mount', async () => {
  const fixture = createSpecificationFixture(true, true), options = await fixture.capture();
  assert.deepEqual(options.Env, ['GAIA_ISOLATED_WORKLOAD=true', `GAIA_WORKSPACE_ID=${fixture.record.binding.workspaceId}`,
    'GAIA_WORKSPACE_GENERATION=3', 'GAIA_WORKLOAD_GUI=true', 'GAIA_WORKLOAD_BROWSER=true',
    'HOME=/workspace-home', 'XDG_CONFIG_HOME=/workspace-home/.config', 'XDG_CACHE_HOME=/workspace-home/.cache', 'XDG_DATA_HOME=/workspace-home/.local/share']);
  const host = options.HostConfig; assert(host);
  assert.deepEqual(host.Tmpfs, { '/tmp': 'rw,nosuid,nodev,noexec,size=64m',
    '/run/gaia-display': 'rw,nosuid,nodev,noexec,size=1m,mode=0700,uid=1000,gid=1000' });
  assert.equal(host.NetworkMode, 'none'); assert.equal(host.ReadonlyRootfs, true);
  assert.deepEqual(host.CapDrop, ['ALL']); assert.deepEqual(host.SecurityOpt, guiWorkloadSecurityOptions(true));
  assert.equal(options.Labels?.['gaia.workspace.gui.seccomp.sha256'], GUI_SECCOMP_PROFILE_SHA256);
  assert.deepEqual(host.RestartPolicy, { Name: 'no' }); assert.equal(host.PidsLimit, 512); assert.equal(host.Init, true);
  assert.equal(options.Labels?.['gaia.workspace.gui.resources'], 'gui-v1');
  assert.equal(host.NanoCpus, 500_000_000); assert.equal(host.Memory, 1024 ** 3);
  assert.equal(options.User, '1000:1000'); assert.equal(options.WorkingDir, '/workspace');
  assert.deepEqual(options.Cmd, ['node', '/app/apps/workspace-executor/dist/isolated/workload/main.js']);
  assert.deepEqual(host.Mounts, [{ Type: 'bind', Source: fixture.paths.files, Target: '/workspace', ReadOnly: false },
    { Type: 'bind', Source: fixture.paths.socket, Target: '/run/gaia-action', ReadOnly: false },
    { Type: 'bind', Source: fixture.paths.egress, Target: '/run/gaia-egress', ReadOnly: true },
    { Type: 'bind', Source: fixture.paths.home, Target: '/workspace-home' }]);
});

test('headless create request keeps its original flags, network isolation and sole tmpfs', async () => {
  const fixture = createSpecificationFixture(false), options = await fixture.capture();
  assert.deepEqual(options.Env, ['GAIA_ISOLATED_WORKLOAD=true', `GAIA_WORKSPACE_ID=${fixture.record.binding.workspaceId}`,
    'GAIA_WORKSPACE_GENERATION=3', 'HOME=/workspace-home', 'XDG_CONFIG_HOME=/workspace-home/.config',
    'XDG_CACHE_HOME=/workspace-home/.cache', 'XDG_DATA_HOME=/workspace-home/.local/share']);
  assert.equal(options.HostConfig?.NetworkMode, 'none');
  assert.deepEqual(options.HostConfig?.Tmpfs, { '/tmp': 'rw,nosuid,nodev,noexec,size=64m' });
  assert.deepEqual(options.HostConfig?.CapDrop, ['ALL']); assert.equal(options.HostConfig?.ReadonlyRootfs, true);
  assert.deepEqual(options.HostConfig?.RestartPolicy, { Name: 'no' });
  assert.equal(options.HostConfig?.PidsLimit, 128); assert.equal(Object.hasOwn(options.HostConfig!, 'Init'), false);
  assert.equal(options.HostConfig?.NanoCpus, 500_000_000); assert.equal(options.HostConfig?.Memory, 268_435_456);
  assert.equal(options.Labels?.['gaia.workspace.gui.resources'], undefined);
});

test('undersized GUI ensure and preflight refuse before storage or Docker creation', async () => {
  for (const resources of [{ cpuMillis: 999 }, { memoryBytes: 2 * 1024 ** 3 - 1 }]) {
    const fixture = createSpecificationFixture(true, true, resources);
    const capacity = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'capacity_unavailable';
    await assert.rejects(fixture.attempt(), capacity);
    await assert.rejects(fixture.runtime.preflight({ version: 1, id: randomUUID(), kind: 'workspace.ensure',
      binding: fixture.record.binding, requestDigest: 'a'.repeat(64), spec: fixture.record.spec }), capacity);
    assert.deepEqual(fixture.counts(), { createCalls: 0, diskCalls: 0 }); assert.equal(fixture.storageCalls(), 0);
  }
});

test('public GUI preflight still refuses before storage verification or a create request', async () => {
  const fixture = createSpecificationFixture(true);
  await assert.rejects(fixture.runtime.preflight({ version: 1, id: randomUUID(), kind: 'workspace.ensure',
    binding: fixture.record.binding, requestDigest: 'a'.repeat(64), spec: fixture.record.spec }),
  error => error instanceof Error && 'code' in error && error.code === 'image_rejected');
  assert.deepEqual(fixture.counts(), { createCalls: 0, diskCalls: 0 });
});
