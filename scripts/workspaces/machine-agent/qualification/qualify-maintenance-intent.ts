import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const directory = '/etc/gaia/workspace-machine-agent';
assert.equal(process.env.GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE, 'true');
assert.equal(process.platform, 'linux');
assert.equal(process.getuid?.(), 0);
const mounts = new Set(
  (await readFile('/proc/self/mountinfo', 'utf8'))
    .trim()
    .split('\n')
    .map((line) => line.split(' ')[4]),
);
for (const path of [directory, '/opt/gaia/workspace-machine-agent']) assert(mounts.has(path));
await Promise.all(
  ['config.json', 'release.json', 'maintenance-pending.json'].map((name) =>
    assert.rejects(lstat(directory + '/' + name), { code: 'ENOENT' }),
  ),
);
const base = '/opt/gaia/apps/workspace-machine-agent/dist/';
const loadInstalledModule = (relative: string) => import(pathToFileURL(base + relative).href);
const { MachineMaintenanceFiles, MachineMaintenancePendingError } = await loadInstalledModule(
  'maintenance/activation/MachineMaintenanceFiles.js',
);
const { createMaintenanceIntent } = await loadInstalledModule(
  'maintenance/activation/MachineMaintenanceIntent.js',
);
const { claimMaintenanceStartup, assertMaintenanceStartupAllowed } = await loadInstalledModule(
  'maintenance/activation/MachineMaintenanceStartup.js',
);
const { MachineOperationGate } = await loadInstalledModule('process/MachineOperationGate.js');
const { installMachineAgentRelease } = await loadInstalledModule(
  'release/installation/MachineReleaseInstallation.js',
);
const { installMachineAgentBootstrap } = await loadInstalledModule(
  'release/bootstrap/MachineBootstrapInstallation.js',
);
const { replaceMachineAgentBootstrap } = await loadInstalledModule(
  'release/bootstrap/MachineBootstrapReplacement.js',
);
const { selectInstalledMachineRelease } = await loadInstalledModule(
  'release/installation/selectInstalledMachineRelease.js',
);
// Synthetic receipt issuer only. These fixed-boundary negatives never qualify a live coordinator.
const syntheticAuthorizer = {
  capture() {
    return Promise.resolve({ syntheticQualificationOnly: true });
  },
  async assertLive() {},
};
const files = new MachineMaintenanceFiles(directory, undefined, syntheticAuthorizer),
  gate = new MachineOperationGate();
const intent = createMaintenanceIntent({
  action: 'upgrade',
  installationId: randomUUID(),
  expectedSelectionSha256: '1'.repeat(64),
  target: { version: 1, releaseId: randomUUID(), manifestSha256: '2'.repeat(64) },
});
await files.prepare(intent);
await files.authorizeStart(intent, '3'.repeat(64));
const original = await readFile(directory + '/maintenance-pending.json');
const refusals: Array<[string, () => Promise<unknown>, ErrorConstructor]> = [
  [
    'payload-install',
    () => installMachineAgentRelease(intent.target.releaseId, intent.target.manifestSha256),
    MachineMaintenancePendingError,
  ],
  [
    'bootstrap-install',
    () => installMachineAgentBootstrap(intent.target.releaseId, intent.target.manifestSha256),
    MachineMaintenancePendingError,
  ],
  [
    'bootstrap-replace',
    () => replaceMachineAgentBootstrap(intent.target.releaseId, intent.target.manifestSha256, '4'.repeat(64)),
    MachineMaintenancePendingError,
  ],
  [
    'selection',
    () => selectInstalledMachineRelease(intent.target, intent.expectedSelectionSha256),
    MachineMaintenancePendingError,
  ],
  ['direct-startup', () => assertMaintenanceStartupAllowed(), Error],
  ['outside-service-ticket', () => claimMaintenanceStartup('3'.repeat(64), intent.target), Error],
  [
    'capacity',
    () =>
      gate.capacity(async () => {
        throw new Error('Capacity callback must not run');
      }),
    MachineMaintenancePendingError,
  ],
  ['completion-without-launch', () => files.complete(intent, '3'.repeat(64), '4'.repeat(32), process.pid), Error],
];
for (const [name, action, error] of refusals) {
  await assert.rejects(action, error);
  console.log(JSON.stringify({ kind: 'maintenance-boundary-refused', name }));
}
const lease = await gate.acquireMaintenance();
await lease.release();
assert.deepEqual(
  await gate.operation(async () => {
    throw new Error('Operation callback must not run');
  }),
  { state: 'outcome_unknown', code: 'operation_conflict' },
);
const child = spawnSync(process.execPath, [base + 'index.js'], { encoding: 'utf8', timeout: 10_000 });
assert.equal(child.status, 78);
assert.equal(child.stdout, '');
assert.equal(child.stderr.trim(), '{"kind":"machine-agent-startup-failed"}');
assert.deepEqual(await readFile(directory + '/maintenance-pending.json'), original);
assert.equal((await lstat(directory + '/maintenance-pending.json')).mode & 0o7777, 0o600);
assert.equal((await readdir(directory + '/maintenance-history')).length, 2);
await assert.rejects(lstat(directory + '/config.json'), { code: 'ENOENT' });
await assert.rejects(lstat(directory + '/release.json'), { code: 'ENOENT' });
console.log(
  JSON.stringify({
    kind: 'machine-maintenance-pending-boundary-qualified',
    operationId: intent.operationId,
    exactRefusals: refusals.length,
    normalEntrypointExit: child.status,
    pendingAndReceiptsRetained: true,
    syntheticAuthorityOnly: true,
    realServiceActivationQualified: false,
  }),
);
