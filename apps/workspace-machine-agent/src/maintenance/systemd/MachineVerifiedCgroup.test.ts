import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LinuxMachineService, assertClosedInitialArmServicePolicy, verifiedMachineServiceCgroup, type MachineServiceCommands } from './LinuxMachineService.js';
import { assertNativeRecipientCgroup } from '../successor/MachineNativeRecipient.js';
import { assertNoQuarantineJob, assertQuarantineCgroupEmpty, assertQuarantineInactive, quarantineCgroupPath } from '../quarantine/LinuxMachineUnitQuarantine.js';
import { quarantineOperatorUnit } from '../quarantine/MachineQuarantineAuthorizer.js';
import { successorIssuerUnit } from '../successor/MachineSuccessorAuthorizer.js';

// Public fixed-path facts from the retained e5fff diagnostic, not a live-kernel fixture.
const installationId = 'aa3da95f-c3a9-4faa-861c-ceaf34369b6c';
const unit = 'gaia-workspace-machine-agent-verified@aa3da95f-c3a9-4faa-861c-ceaf34369b6c.service';
const slice = 'system-gaia\\x2dworkspace\\x2dmachine\\x2dagent\\x2dverified.slice';
const group = '/system.slice/system-gaia\\x2dworkspace\\x2dmachine\\x2dagent\\x2dverified.slice/' + unit;
const dropIn = '/etc/systemd/system/' + unit + '.d/10-retained-disk.conf';
function manager(): Record<string, string> {
  const root = '/var/lib/gaia-machine-installations/' + installationId;
  return { Id: unit, Names: unit, LoadState: 'loaded', ActiveState: 'active', SubState: 'running', MainPID: '12569',
    InvocationID: '62bfc4480fb248f3bf8361daab4a8b41', Slice: slice, ControlGroup: group,
    FragmentPath: '/etc/systemd/system/gaia-workspace-machine-agent-verified@.service', DropInPaths: dropIn,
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

/** Only file/source verification is replaced. Actual owning manager policy and bind checks execute.
 * These synthetic ports do not assert Linux/root or protected installed-source qualification. */
class PolicyFixtureService extends LinuxMachineService {
  sources = 0;

  override async verifySources(): Promise<void> { this.sources += 1; }
}

function service(state: Record<string, string>) {
  const calls: string[][] = [];
  const commands: MachineServiceCommands = {
    async systemctl(args) {
      calls.push([...args]);
      if (args.includes(unit)) return properties(state);
      return 'ActiveState=inactive\nMainPID=0';
    },
    async journal() { throw new Error('Unexpected journal access in policy fixture'); },
  };
  return { adapter: new PolicyFixtureService(installationId, '/srv/gaia-data', commands), calls };
}

test('owning loaded-service verification accepts captured normal template metadata and requests both properties', async () => {
  const f = service(manager()), state = await f.adapter.verifyInstallation();
  assert.equal(state.ControlGroup, group); assert.equal(f.adapter.sources, 1);
  const observed = f.calls.find(args => args.includes(unit))?.find(arg => arg.startsWith('--property='));
  assert(observed?.split('=')[1].split(',').includes('Slice'));
  assert(observed?.split('=')[1].split(',').includes('ControlGroup'));
  assert.equal(verifiedMachineServiceCgroup(unit), group);
});

test('owning verification refuses old direct and foreign-parent groups even with the correct unit suffix', async () => {
  for (const ControlGroup of ['/system.slice/' + unit, '/user.slice/' + unit, group + '/child']) {
    await assert.rejects(service({ ...manager(), ControlGroup }).adapter.verifyInstallation());
  }
});

test('unknown missing or disagreeing Slice metadata refuses before the owning service can be trusted', async () => {
  for (const Slice of ['', 'system.slice', 'foreign.slice']) {
    await assert.rejects(service({ ...manager(), Slice }).adapter.verifyInstallation());
  }
  const missing = manager(); delete missing.Slice;
  await assert.rejects(service(missing).adapter.verifyInstallation());
});

test('fixed unit derivation and quarantine identity refuse malformed UUID references names traversal and aliases', () => {
  for (const wrong of [unit.replace(installationId, '../outside'), unit + '/child', '../' + unit,
    unit.replace('verified@', 'other@'), unit.replace(installationId, installationId.toUpperCase())]) {
    assert.throws(() => verifiedMachineServiceCgroup(wrong));
  }
  const changes: Record<string, string>[] = [{ Id: unit + '.other' }, { Names: unit + ' alias.service' }, { MainPID: '1' }, { ActiveState: 'failed' }];
  for (const change of changes) {
    assert.throws(() => assertQuarantineInactive({ ...inactive(), ...change }, unit));
  }
});

test('recipient production parser accepts one exact captured unified kernel group', () => {
  assert.doesNotThrow(() => assertNativeRecipientCgroup('0::' + group + '\n', unit));
});

test('recipient parser refuses stale different direct duplicate and incorrectly encoded cgroup observations', () => {
  const other = group.replace(installationId, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  for (const contents of ['0::/system.slice/' + unit, '0::' + other, '0::' + group + '\n0::' + group,
    '0::' + group.replaceAll('\\x2d', '-'), '0::' + group.replaceAll('\\x2d', '\\134x2d'), '1:cpu:' + group]) {
    assert.throws(() => assertNativeRecipientCgroup(contents, unit));
  }
});

test('a live manager cannot clear its group or silently switch the advertised group', async () => {
  for (const ControlGroup of ['', '/system.slice/other.service']) {
    await assert.rejects(service({ ...manager(), ControlGroup }).adapter.verifyInstallation());
  }
  const missing = manager(); delete missing.ControlGroup;
  await assert.rejects(service(missing).adapter.verifyInstallation());
});

test('loaded inactive PID0 permits only empty or exact nested manager group with the required Slice', async () => {
  for (const ControlGroup of ['', group]) {
    await service({ ...inactive(), ControlGroup }).adapter.verifyInstallation();
    assertQuarantineInactive({ ...inactive(), ControlGroup }, unit);
  }
  assert.throws(() => assertQuarantineInactive({ ...inactive(), ControlGroup: '/system.slice/' + unit }, unit));
});

test('terminal empty manager group derives the real nested filesystem path rather than wrong direct-path absence', () => {
  const state = { ...inactive(), ControlGroup: '' };
  const actual = quarantineCgroupPath(state, unit);
  assert.equal(actual, '/sys/fs/cgroup' + group);
  assert.notEqual(actual, '/sys/fs/cgroup/system.slice/' + unit);
  assert.throws(() => assertQuarantineCgroupEmpty('populated 1\nfrozen 0\n', '12569\n'));
});

test('actual-group content parser requires both populated0 and no remaining process', () => {
  assertQuarantineCgroupEmpty('populated 0\nfrozen 0\n', '');
  for (const [events, processes] of [['populated 1\nfrozen 0\n', ''], ['populated 0\n', '12569\n']]) {
    assert.throws(() => assertQuarantineCgroupEmpty(events, processes));
  }
});

test('missing duplicate conflicting and unknown populated markers never supply an empty-group observation', () => {
  for (const events of ['', 'frozen 0\n', 'populated 0\npopulated 0\n', 'populated 0\npopulated 1\n', 'populated unknown\n']) {
    assert.throws(() => assertQuarantineCgroupEmpty(events, ''));
  }
});

test('masked cleared metadata retains only the deterministic group and unknown masked Slice remains closed', () => {
  const masked = { ...inactive(), LoadState: 'masked', Slice: '', ControlGroup: '' };
  assert.equal(quarantineCgroupPath(masked, unit), '/sys/fs/cgroup' + group);
  for (const changed of [{ Slice: 'system.slice' }, { Slice: 'unknown.slice' }, { LoadState: 'not-found' }, { ControlGroup: '/foreign' }]) {
    assert.throws(() => quarantineCgroupPath({ ...masked, ...changed }, unit));
  }
  assertNoQuarantineJob('', unit);
  for (const jobs of ['1 ' + unit + ' start waiting', '1 ' + unit + ' stop running', 'unknown output']) {
    assert.throws(() => assertNoQuarantineJob(jobs, unit));
  }
});

test('issuer families retain their existing roles UUID guards and are never accepted as verified template units', () => {
  const issuer = 'gaia-machine-quarantine-' + installationId + '.service';
  assert.equal(quarantineOperatorUnit('0::/system.slice/' + issuer), issuer);
  const successor = 'gaia-machine-successor-handoff-' + installationId + '.service';
  assert.equal(successorIssuerUnit('0::/system.slice/' + successor, 'successor-handoff'), successor);
  assert.throws(() => successorIssuerUnit('0::/system.slice/' + successor, 'successor-preparation'));
  assert.throws(() => verifiedMachineServiceCgroup(issuer));
  assert.throws(() => verifiedMachineServiceCgroup(successor));
});

// Exact public failed/78 shape from the retained initial-arm failure. Kernel/process
// emptiness remains a separate recovery-observation obligation, not this policy fixture.
const originalArmInvocation = '2abf625a48a849a9bfe6135b0e15f4ed';
function failedInitialArm(): Record<string, string> {
  return { ...manager(), ActiveState: 'failed', SubState: 'failed', MainPID: '0', ControlGroup: '',
    Result: 'exit-code', ExecMainCode: '1', ExecMainStatus: '78', InvocationID: originalArmInvocation };
}
test('closed initial-arm adapter accepts exact failed78 without relaxing ordinary installation verification', async () => {
  const captured = failedInitialArm(), f = service(captured);
  assert.deepEqual(await f.adapter.verifyClosedInitialArmInstallation(originalArmInvocation), captured);
  assert.equal(f.adapter.sources, 1);
  assert.equal(f.calls.filter(args => !args.includes(unit)).length, 2);
  await assert.rejects(service(captured).adapter.verifyInstallation());
  for (const ControlGroup of ['', group]) {
    await service({ ...inactive(), ControlGroup }).adapter.verifyClosedInitialArmInstallation(originalArmInvocation);
  }
});
test('closed initial-arm refuses stale invocation, live/foreign group, other failure, changed unit policy and binds', async () => {
  const faults: Record<string, string>[] = [{ InvocationID: '0'.repeat(32) }, { MainPID: '9191' }, { ActiveState: 'active' },
    { SubState: 'dead' }, { Result: 'signal' }, { ExecMainCode: '2' }, { ExecMainStatus: '1' },
    { ControlGroup: '/system.slice/' + unit }, { Slice: 'system.slice' }, { Restart: 'always' },
    { BindPaths: '/other:/etc/gaia/workspace-machine-agent' }, { BindReadOnlyPaths: '/other:/opt/gaia/workspace-machine-agent' }];
  for (const fault of faults) {
    await assert.rejects(service({ ...failedInitialArm(), ...fault }).adapter.verifyClosedInitialArmInstallation(originalArmInvocation));
  }
  for (const original of ['', '0', originalArmInvocation.toUpperCase()]) {
    assert.throws(() => assertClosedInitialArmServicePolicy(failedInitialArm(), unit, dropIn, original));
  }
  const missing = failedInitialArm(); delete missing.ControlGroup;
  assert.throws(() => assertClosedInitialArmServicePolicy(missing, unit, dropIn, originalArmInvocation));
});
