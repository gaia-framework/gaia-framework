import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertMachineServicePolicy, assertMachineServiceProcessStatus, assertServiceBind, hasMachineServiceAuthorization, hasMachineServiceProcessEvent, machineServiceDiskDropIn, parseSystemdProperties } from './LinuxMachineService.js';
import { assertMaintenanceAdmissionFence, assertNoMaintenanceWriter, pathsOverlap, type MaintenanceContainerObservation } from '../activation/MachineMaintenanceIdle.js';
import type { ManagedWorkspace } from '../../workspaces/WorkspaceLifecycleContracts.js';
import { parseMachineServiceInstallation } from '../MachineServiceInstallation.js';
import { maintenanceServiceUnit, parseMaintenanceArguments } from '../activation/MachineMaintenanceIntent.js';
import { machineServiceInstance } from './MachineServiceInstance.js';
import { assertMaintenanceCompatible, MAINTENANCE_CAPABILITY_PATH, MAINTENANCE_CONTRACT } from '../MachineMaintenanceCompatibility.js';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import type { MachineAgentReleaseManifest } from '../../release/manifest/MachineAgentReleaseManifest.js';
import { assertMachineMaintenanceCatalogMount } from '../activation/MachineMaintenanceCatalog.js';

const installationId = randomUUID(), machineId = randomUUID(), unit = maintenanceServiceUnit(installationId);
const dropIn = '/etc/systemd/system/' + unit + '.d/10-retained-disk.conf';
function policy() {
  return { Id: unit, LoadState: 'loaded', FragmentPath: '/etc/systemd/system/gaia-workspace-machine-agent-verified@.service', DropInPaths: dropIn,
    User: 'root', Group: 'root', Restart: 'no', KillMode: 'control-group', NoNewPrivileges: 'yes', ProtectSystem: 'strict', ProtectHome: 'yes', PrivateTmp: 'yes',
    ProtectKernelTunables: 'yes', ProtectKernelModules: 'yes', ProtectKernelLogs: 'yes', ProtectControlGroups: 'yes', RestrictNamespaces: 'yes',
    RestrictSUIDSGID: 'yes', NeedDaemonReload: 'no', RootDirectory: '', RootImage: '', ActiveState: 'inactive', MainPID: '0',
    Slice: 'system-gaia\\x2dworkspace\\x2dmachine\\x2dagent\\x2dverified.slice', ControlGroup: '' };
}

function container(): MaintenanceContainerObservation {
  return { Config: { Labels: {} }, State: { Running: false }, HostConfig: { Privileged: false }, Mounts: [] };
}

test('container host catalog view requires one actual read-only mount and refuses absent, writable or duplicate views', () => {
  const row = '100 99 0:1 /var/lib/gaia-machine-installations /var/lib/gaia-machine-installations ro,relatime - ext4 /dev/root rw';
  assertMachineMaintenanceCatalogMount(row);
  for (const invalid of ['', row.replace(' ro,relatime ', ' rw,relatime '), row + '\n' + row,
    row.replace(' /var/lib/gaia-machine-installations ro,relatime ', ' /unrelated ro,relatime ')]) {
    assert.throws(() => assertMachineMaintenanceCatalogMount(invalid));
  }
});

test('maintenance compatibility requires the manifest-bound private pending catalog and complete reader modules', () => {
  const paths = ['maintenance/MachineMaintenanceStartup.js', 'maintenance/MachineMaintenanceFiles.js',
    'maintenance/MachineMaintenanceCatalog.js', 'maintenance/MachineMaintenancePendingError.js', 'maintenance/MachineMaintenanceAuthorizer.js', 'process/MachineOperationGate.js', 'service/runMachineAgent.js',
    'maintenance/MachineQuarantineIntent.js', 'maintenance/MachineQuarantineFiles.js', 'maintenance/MachineQuarantineCoordinator.js',
    'maintenance/LinuxMachineQuarantinePlatform.js', 'maintenance/LinuxMachineUnitQuarantine.js', 'maintenance/MachineQuarantineAuthorizer.js',
    'maintenance/MachineQuarantineStorage.js', 'maintenance/MachineQuarantineDropIn.js', 'maintenance/quarantine-service.js', 'maintenance/quarantine-maintenance.js',
    'maintenance/MachineSuccessorIntent.js', 'maintenance/MachineSuccessorRecords.js', 'maintenance/MachineSuccessorHistory.js',
    'maintenance/MachineSuccessorFiles.js', 'maintenance/MachineSuccessorCoordinator.js', 'maintenance/MachineSuccessorAuthorizer.js',
    'maintenance/MachineSuccessorAdmission.js', 'maintenance/MachineNativeSuccessorAdmission.js', 'maintenance/MachineNativeRecipient.js',
    'maintenance/MachineSuccessorCatalog.js', 'maintenance/MachineSuccessorPayload.js', 'maintenance/MachineSuccessorAuthority.js',
    'maintenance/LinuxMachineSuccessorPlatform.js', 'maintenance/prepare-successor.js', 'maintenance/prepare-successor-service.js',
    'maintenance/handoff-successor.js', 'maintenance/handoff-successor-service.js', 'service/createMachineAgent.js',
    'service/machineAgentWork.js', 'release/InstalledMachineRelease.js', 'release/verifyMachineAgentRelease.js'];
  const manifest: MachineAgentReleaseManifest = { formatVersion: 1, protocolVersion: 1, agentStateVersion: 1, nodeMajor: 24,
    architecture: 'linux/amd64', sourceRevision: '1'.repeat(40), imageId: 'sha256:' + '2'.repeat(64),
    entrypoint: 'apps/workspace-machine-agent/dist/index.js', entries: paths.map(path => ({ kind: 'file',
      path: 'apps/workspace-machine-agent/dist/' + path, mode: 0o600, bytes: 0, sha256: digest('') })) };
  manifest.entries.push({ kind: 'file', path: MAINTENANCE_CAPABILITY_PATH, mode: 0o600,
    bytes: Buffer.byteLength(MAINTENANCE_CONTRACT), sha256: digest(MAINTENANCE_CONTRACT) });
  assertMaintenanceCompatible(manifest);

  const originalPath = 'apps/workspace-machine-agent/dist/maintenance/MachineMaintenanceStartup.js';
  const implementationPath = 'apps/workspace-machine-agent/dist/maintenance/activation/MachineMaintenanceStartup.js';
  const original = manifest.entries.find(entry => entry.path === originalPath);
  assert(original?.kind === 'file');
  const wrapper = "export * from './activation/MachineMaintenanceStartup.js';\n";
  const entries = manifest.entries.map(entry => entry === original
    ? { ...original, bytes: Buffer.byteLength(wrapper), sha256: digest(wrapper) }
    : entry);
  assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries }), /tool set is incomplete/);
  assertMaintenanceCompatible({ ...manifest, entries: [...entries, { ...original, path: implementationPath }] });

  const older = MAINTENANCE_CONTRACT.replace(',"privatePendingCatalog":1', '');
  assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries: manifest.entries.map(entry => entry.path === MAINTENANCE_CAPABILITY_PATH
    ? { kind: 'file', path: entry.path, mode: 0o600, bytes: Buffer.byteLength(older), sha256: digest(older) } : entry) }));
  const withoutContainerView = MAINTENANCE_CONTRACT.replace(',"containerCatalogMount":1', '');
  assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries: manifest.entries.map(entry => entry.path === MAINTENANCE_CAPABILITY_PATH
    ? { kind: 'file', path: entry.path, mode: 0o600, bytes: Buffer.byteLength(withoutContainerView), sha256: digest(withoutContainerView) } : entry) }));
  const withoutAuthorizer = MAINTENANCE_CONTRACT.replace(',"liveAuthorizer":1', '');
  assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries: manifest.entries.map(entry => entry.path === MAINTENANCE_CAPABILITY_PATH
    ? { kind: 'file', path: entry.path, mode: 0o600, bytes: Buffer.byteLength(withoutAuthorizer), sha256: digest(withoutAuthorizer) } : entry) }));
  const withoutQuarantine = MAINTENANCE_CONTRACT.replace(',"quarantineIntent":1', '');
  assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries: manifest.entries.map(entry => entry.path === MAINTENANCE_CAPABILITY_PATH
    ? { kind: 'file', path: entry.path, mode: 0o600, bytes: Buffer.byteLength(withoutQuarantine), sha256: digest(withoutQuarantine) } : entry) }));
  const withoutDropIn = MAINTENANCE_CONTRACT.replace(',"quarantineDropIn":1', '');
  assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries: manifest.entries.map(entry => entry.path === MAINTENANCE_CAPABILITY_PATH
    ? { kind: 'file', path: entry.path, mode: 0o600, bytes: Buffer.byteLength(withoutDropIn), sha256: digest(withoutDropIn) } : entry) }));
  for (const path of paths.slice(2, 5)) {
    assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries: manifest.entries.filter(entry => !entry.path.endsWith(path)) }));
  }
  for (const field of ['nativeSuccessorPreparation', 'nativeSuccessorHandoff', 'successorInvocationAdmission', 'explicitSuccessorRestart']) {
    const unsupported = MAINTENANCE_CONTRACT.replace(',"' + field + '":1', '');
    assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries: manifest.entries.map(entry => entry.path === MAINTENANCE_CAPABILITY_PATH
      ? { kind: 'file', path: entry.path, mode: 0o600, bytes: Buffer.byteLength(unsupported), sha256: digest(unsupported) } : entry) }));
  }
  for (const path of paths.filter(path => path.includes('Successor') || path.includes('successor-') || path.includes('NativeRecipient'))) {
    assert.throws(() => assertMaintenanceCompatible({ ...manifest, entries: manifest.entries.filter(entry => !entry.path.endsWith(path)) }));
  }
});

test('service installation pins original public identity, assignment, operator config and bootstrap authority without paths', () => {
  const input = { version: 1, installationId, assignment: { machineId, computerId: randomUUID(), userId: 'original-logical-owner', assignmentGeneration: 1 },
    publicKey: 'a'.repeat(43), configurationSha256: '1'.repeat(64), bootstrapAuthoritySha256: '2'.repeat(64) };
  assert.deepEqual(parseMachineServiceInstallation(JSON.stringify(input)), input);
  for (const extra of [{ path: '/tmp/other' }, { installationId: '../escape' }, { publicKey: 'private material' }, { version: 2 },
    { assignment: { ...input.assignment, userId: '' } }, { configurationSha256: 'bad' }]) assert.throws(() => parseMachineServiceInstallation(JSON.stringify({ ...input, ...extra })));
});

test('operator arguments permit only exact actions and UUID/digest references', () => {
  const args = ['activate', installationId, randomUUID(), '1'.repeat(64), '2'.repeat(64)];
  assert.equal(parseMaintenanceArguments(args).action, 'activate');
  for (const invalid of [args.slice(1), [...args, 'operation-id'], ['restart', ...args.slice(1)], ['upgrade', '../other', ...args.slice(2)]]) {
    assert.throws(() => parseMaintenanceArguments(invalid));
  }
});

test('installation namespace roots derive solely from the installation UUID', () => {
  assert.deepEqual(machineServiceInstance(installationId), { root: '/var/lib/gaia-machine-installations/' + installationId,
    input: '/var/lib/gaia-machine-installations/' + installationId + '/input', releases: '/var/lib/gaia-machine-installations/' + installationId + '/release-root' });
  assert.throws(() => machineServiceInstance('../other'));
});

test('retained disk drop-in grants exactly the approved daemon-visible path and refuses injection or general host roots', () => {
  assert.equal(machineServiceDiskDropIn('/srv/gaia-data-test'), '[Unit]\nRequiresMountsFor=/srv/gaia-data-test\n\n[Service]\nReadWritePaths=/srv/gaia-data-test\n');
  for (const value of ['/', '/srv', '/tmp/data', '/srv/gaia-data\nExecStart=/bin/sh', '/srv/gaia-data/%i']) assert.throws(() => machineServiceDiskDropIn(value));
});

test('systemd observations reject duplicate and malformed properties', () => {
  assert.deepEqual(parseSystemdProperties('ActiveState=inactive\nMainPID=0\n'), { ActiveState: 'inactive', MainPID: '0' });
  for (const value of ['MainPID=1\nMainPID=2', 'missing separator', '=value']) assert.throws(() => parseSystemdProperties(value));
});

test('live unit authority rejects extra drop-ins, changed identity, weak policy and stale daemon state', () => {
  assertMachineServicePolicy(policy(), unit, dropIn);
  for (const extra of [{ DropInPaths: dropIn + ' /tmp/override' }, { User: 'other' }, { Restart: 'always' }, { ProtectSystem: 'no' },
    { NoNewPrivileges: 'no' }, { NeedDaemonReload: 'yes' }, { RootDirectory: '/tmp/root' }]) {
    assert.throws(() => assertMachineServicePolicy({ ...policy(), ...extra }, unit, dropIn));
  }
});

test('private namespace bindings reject additional mounts, wrong sources and nonrecursive alternatives', () => {
  assertServiceBind('/private:/fixed:rbind', '/private', '/fixed');
  assertServiceBind('/private:/fixed', '/private', '/fixed');
  for (const value of ['/other:/fixed:rbind', '/private:/fixed:norbind', '/private:/fixed:rbind /other:/extra:rbind']) {
    assert.throws(() => assertServiceBind(value, '/private', '/fixed'));
  }
});

test('authorization requires the actual root executable, exact unit, PID, invocation and authorized event', () => {
  const startup = { selectionSha256: '1'.repeat(64), invocationId: '2'.repeat(32), pid: 1234 };
  const row = { _SYSTEMD_UNIT: unit, _SYSTEMD_INVOCATION_ID: startup.invocationId, _PID: '1234', _UID: '0',
    _EXE: '/opt/gaia/node/bin/node', _CMDLINE: '/opt/gaia/node/bin/node /opt/gaia/workspace-machine-agent/launcher/apps/workspace-machine-agent/dist/release/run-selected-release.js',
    MESSAGE: JSON.stringify({ kind: 'machine-agent-state', status: 'authorized' }) };
  assert.equal(hasMachineServiceAuthorization(JSON.stringify(row), unit, startup), true);
  for (const extra of [{ _PID: '1235' }, { _UID: '1000' }, { _SYSTEMD_INVOCATION_ID: '3'.repeat(32) }, { _SYSTEMD_UNIT: 'unrelated.service' },
    { _EXE: '/usr/bin/node' }, { _CMDLINE: '/opt/gaia/node/bin/node /unrelated/script.js' },
    { MESSAGE: JSON.stringify({ kind: 'machine-agent-state', status: 'disconnected' }) }, { MESSAGE: 'private malformed text' }]) {
    assert.equal(hasMachineServiceAuthorization(JSON.stringify({ ...row, ...extra }), unit, startup), false);
  }
});

test('startup requires a real verified-bootstrap kernel journal event, independently of later authentication', () => {
  const startup = { selectionSha256: '1'.repeat(64), invocationId: '2'.repeat(32), pid: 1234 };
  const row = { _SYSTEMD_UNIT: unit, _SYSTEMD_INVOCATION_ID: startup.invocationId, _PID: '1234', _UID: '0',
    _EXE: '/opt/gaia/node/bin/node', _CMDLINE: '/opt/gaia/node/bin/node /opt/gaia/workspace-machine-agent/launcher/apps/workspace-machine-agent/dist/release/run-selected-release.js',
    MESSAGE: JSON.stringify({ kind: 'machine-release-launch-verified' }) };
  assert.equal(hasMachineServiceProcessEvent(JSON.stringify(row), unit, startup), true);
  assert.equal(hasMachineServiceAuthorization(JSON.stringify(row), unit, startup), false);
  for (const changed of [{ _EXE: '/untrusted/node' }, { _CMDLINE: row._CMDLINE + ' --check' }, { _PID: '1235' },
    { _SYSTEMD_INVOCATION_ID: '3'.repeat(32) }, { _UID: '1000' }, { MESSAGE: JSON.stringify({ kind: 'unverified' }) }]) {
    assert.equal(hasMachineServiceProcessEvent(JSON.stringify({ ...row, ...changed }), unit, startup), false);
  }
});

test('live root process requires no-new-privileges and exactly the established ownership capabilities', () => {
  const status = 'Uid:\t0\t0\t0\t0\nNoNewPrivs:\t1\nCapEff:\t000000000000000b\nCapBnd:\t000000000000000b\nCapAmb:\t0000000000000000\n';
  assertMachineServiceProcessStatus(status);
  for (const changed of [status.replace('NoNewPrivs:\t1', 'NoNewPrivs:\t0'), status.replaceAll('000000000000000b', '000000000000000f'),
    status.replace('Uid:\t0\t0\t0\t0', 'Uid:\t1000\t1000\t1000\t1000'), status.replace('CapAmb:\t0000000000000000', 'CapAmb:\t0000000000000001')]) {
    assert.throws(() => assertMachineServiceProcessStatus(changed));
  }
});

test('newer admission generations retain the older physical writer binding while stale or foreign fences refuse', () => {
  const assignment = { machineId, computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 };
  const workspace: ManagedWorkspace = { binding: { ...assignment, workspaceId: randomUUID(), workspaceGeneration: 2 }, state: 'deleted',
    operationId: randomUUID(), updatedAt: new Date().toISOString(), spec: { supervisorImage: 'sha256:' + 'a'.repeat(64),
      workloadImage: 'sha256:' + 'b'.repeat(64), gui: false, cpuMillis: 1000, memoryBytes: 536870912 } };
  const fence = { binding: { ...workspace.binding, workspaceGeneration: 3 }, deleted: true };
  assertMaintenanceAdmissionFence(workspace, fence, assignment);
  for (const changed of [{ ...fence, deleted: false }, { ...fence, extra: true },
    { ...fence, binding: { ...fence.binding, workspaceGeneration: 1 } }, { ...fence, binding: { ...fence.binding, workspaceId: randomUUID() } },
    { ...fence, binding: { ...fence.binding, userId: 'another-owner' } }]) {
    assert.throws(() => assertMaintenanceAdmissionFence(workspace, changed, assignment));
  }
});

test('path ancestry rejects writers of the data root and its parents without matching similarly named siblings', () => {
  for (const [one, two] of [['/', '/srv/data'], ['/srv', '/srv/data'], ['/srv/data/home', '/srv/data']]) assert(pathsOverlap(one, two));
  assert.equal(pathsOverlap('/srv/data-other', '/srv/data'), false);
});

test('a stopped owned container still requires inspection and is never implicitly removed or adopted', async () => {
  const info = container(); info.Config.Labels = { 'gaia.machine.id': machineId };
  await assert.rejects(assertNoMaintenanceWriter(info, machineId, ['/srv/gaia-data']));
});

test('running privileged or host-PID actors prevent claiming independent idle state', async () => {
  for (const host of [{ Privileged: true }, { Privileged: false, PidMode: 'host' }]) {
    const info = container(); info.State.Running = true; info.HostConfig = host;
    await assert.rejects(assertNoMaintenanceWriter(info, machineId, ['/srv/gaia-data']));
  }
});

test('bind aliases and missing descendant paths cannot hide a retained data writer', { skip: process.platform !== 'linux' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-maintenance-bind-')); let passed = false;
  try {
    const alias = join(directory, 'alias'); await symlink(directory, alias);
    for (const source of [alias, join(alias, 'not-created-yet')]) {
      const info = container(); info.Mounts = [{ Type: 'bind', Source: source, RW: true }];
      await assert.rejects(assertNoMaintenanceWriter(info, machineId, [directory]));
    }
    const unrelated = container(); unrelated.Mounts = [{ Type: 'bind', Source: '/unrelated-missing-path', RW: true }];
    await assertNoMaintenanceWriter(unrelated, machineId, [directory]); passed = true;
  } finally {
    if (passed) await rm(directory, { recursive: true });
    else console.error(JSON.stringify({ kind: 'machine-maintenance-bind-test-retained', directory }));
  }
});

test('read-only retained-data references do not become writable mounts during observation', { skip: process.platform !== 'linux' }, async () => {
  const info = container(); info.Mounts = [{ Type: 'bind', Source: '/srv/gaia-data', RW: false }];
  await assertNoMaintenanceWriter(info, machineId, ['/srv/gaia-data']);
});

test('read-only Docker API mounts still expose host authority and refuse', { skip: process.platform !== 'linux' }, async () => {
  const info = container(); info.Mounts = [{ Type: 'bind', Source: '/var/run/docker.sock', RW: false }];
  await assert.rejects(assertNoMaintenanceWriter(info, machineId, ['/srv/gaia-data']));
});

function terminalApiContainer(): MaintenanceContainerObservation {
  return { Config: { Labels: {} }, State: { Running: false, Status: 'exited', Pid: 0, Paused: false, Restarting: false },
    HostConfig: { Privileged: false, RestartPolicy: { Name: 'no', MaximumRetryCount: 0 } },
    Mounts: [{ Type: 'bind', Source: '/var/run/docker.sock', RW: true }] };
}

test('retained unrelated Docker API containers require confirmed terminal PID0 and no automatic restart', { skip: process.platform !== 'linux' }, async () => {
  await assertNoMaintenanceWriter(terminalApiContainer(), machineId, ['/srv/gaia-data']);
});

test('Docker API actors refuse running, ambiguous terminal state or any automatic restart policy', { skip: process.platform !== 'linux' }, async () => {
  for (const change of [{ Running: true }, { Pid: 123 }, { Paused: true }, { Restarting: true }, { Status: 'created' }, { Pid: undefined }]) {
    const info = terminalApiContainer(); info.State = { ...info.State, ...change };
    await assert.rejects(assertNoMaintenanceWriter(info, machineId, ['/srv/gaia-data']));
  }
  for (const Name of ['always', 'unless-stopped', 'on-failure', '']) {
    const info = terminalApiContainer(); info.HostConfig.RestartPolicy = { Name, MaximumRetryCount: 0 };
    await assert.rejects(assertNoMaintenanceWriter(info, machineId, ['/srv/gaia-data']));
  }
});

test('writable volume aliases on the protected filesystem refuse even outside lexical roots', { skip: process.platform !== 'linux' }, async () => {
  const info = container(); info.Mounts = [{ Type: 'volume', Source: tmpdir(), RW: true }];
  await assert.rejects(assertNoMaintenanceWriter(info, machineId, ['/different-protected-root'], (await lstat(tmpdir())).dev));
});
