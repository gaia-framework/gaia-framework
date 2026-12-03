import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LinuxMachineService, type MachineServiceCommands } from './LinuxMachineService.js';
import { assertQuarantineInactive } from '../quarantine/LinuxMachineUnitQuarantine.js';

// These imports/methods all predate the correction. This test can reach fdd's real owning logic.
// Shared retained capture facts are synthetic inputs, never a claim of live Linux/root qualification.
const installationId = 'aa3da95f-c3a9-4faa-861c-ceaf34369b6c';
const unit = 'gaia-workspace-machine-agent-verified@aa3da95f-c3a9-4faa-861c-ceaf34369b6c.service';
const slice = 'system-gaia\\x2dworkspace\\x2dmachine\\x2dagent\\x2dverified.slice';
const actualGroup = '/system.slice/system-gaia\\x2dworkspace\\x2dmachine\\x2dagent\\x2dverified.slice/' + unit;
function manager(): Record<string, string> {
  const root = '/var/lib/gaia-machine-installations/' + installationId;
  return { Id: unit, Names: unit, LoadState: 'loaded', ActiveState: 'active', SubState: 'running', MainPID: '12569',
    InvocationID: '62bfc4480fb248f3bf8361daab4a8b41', Slice: slice, ControlGroup: actualGroup,
    FragmentPath: '/etc/systemd/system/gaia-workspace-machine-agent-verified@.service',
    DropInPaths: '/etc/systemd/system/' + unit + '.d/10-retained-disk.conf',
    User: 'root', Group: 'root', Restart: 'no', KillMode: 'control-group', NoNewPrivileges: 'yes', ProtectSystem: 'strict',
    ProtectHome: 'yes', PrivateTmp: 'yes', ProtectKernelTunables: 'yes', ProtectKernelModules: 'yes', ProtectKernelLogs: 'yes',
    ProtectControlGroups: 'yes', RestrictNamespaces: 'yes', RestrictSUIDSGID: 'yes', NeedDaemonReload: 'no', RootDirectory: '', RootImage: '',
    BindPaths: root + '/input:/etc/gaia/workspace-machine-agent',
    BindReadOnlyPaths: root + '/release-root:/opt/gaia/workspace-machine-agent' };
}

function inactive(): Record<string, string> { return { ...manager(), ActiveState: 'inactive', SubState: 'dead', MainPID: '0', InvocationID: '' }; }

function properties(state: Record<string, string>): string {
  return Object.entries(state).map(([key, value]) => key + '=' + value).join('\n');
}

/** Existing source-verification extension point only: real owning manager policy/bind checks remain.
 * Neither installed-source filesystem safety nor actual native process authority is qualified here. */
class PolicyFixtureService extends LinuxMachineService {
  verifiedFixtureSources = 0;

  override async verifySources(): Promise<void> { this.verifiedFixtureSources += 1; }
}

function fixture(state: Record<string, string>) {
  const calls: string[][] = [];
  const commands: MachineServiceCommands = {
    async systemctl(args) {
      calls.push([...args]);
      if (args.includes(unit)) return properties(state);
      return 'ActiveState=inactive\nMainPID=0';
    },
    async journal() { throw new Error('Unexpected journal in manager-policy unit fixture'); },
  };
  return { service: new PolicyFixtureService(installationId, '/srv/gaia-data', commands), calls };
}

async function refusesOwningService(state: Record<string, string>): Promise<void> {
  const f = fixture(state);
  await assert.rejects(f.service.verifyInstallation());
  assert.equal(f.service.verifiedFixtureSources, 1);
  assert(f.calls.some(args => args.includes(unit)));
}

test('old-compatible legitimate nested inactive quarantine metadata must be accepted', () => {
  assert.doesNotThrow(() => assertQuarantineInactive(inactive(), unit));
});

test('old-compatible control actual normal nested manager reaches owning verification successfully', async () => {
  const f = fixture(manager()), observed = await f.service.verifyInstallation();
  assert.equal(observed.ControlGroup, actualGroup);
  assert.equal(f.service.verifiedFixtureSources, 1);
  assert(f.calls.some(args => args.includes(unit)));
});

test('old-compatible owning service must reject a foreign Slice even with the expected nested group', async () => {
  await refusesOwningService({ ...manager(), Slice: 'foreign.slice' });
});

test('old-compatible owning service must reject absent Slice metadata', async () => {
  const missing = manager(); delete missing.Slice;
  await refusesOwningService(missing);
});

test('old-compatible owning service must reject an empty live ControlGroup', async () => {
  await refusesOwningService({ ...manager(), ControlGroup: '' });
});

test('old-compatible owning service must reject the same unit under a foreign cgroup parent', async () => {
  await refusesOwningService({ ...manager(), ControlGroup: '/user.slice/' + unit });
});

test('old-compatible inactive empty-group quarantine cannot trust unknown Slice metadata', () => {
  assert.throws(() => assertQuarantineInactive({ ...inactive(), ControlGroup: '', Slice: 'foreign.slice' }, unit));
});

test('old-compatible control correct loaded inactive metadata with cleared group remains allowed', () => {
  assert.doesNotThrow(() => assertQuarantineInactive({ ...inactive(), ControlGroup: '' }, unit));
});
