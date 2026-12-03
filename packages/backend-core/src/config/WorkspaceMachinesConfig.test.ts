import assert from 'node:assert/strict';
import { WorkspaceMachineProfileSchema, WorkspaceMachinesSchema } from './WorkspaceMachinesConfig.js';
import { BackendConfigSchema } from './schema.js';

describe('Opt-in machine management configuration', () => {
  const key = Buffer.alloc(32, 23).toString('base64');
  const enabled = { enabled: true, audience: 'wss://machines.example/workspace-machines/connect', authorityKey: key };

  it('defaults to disabled without generating credentials or requiring an endpoint', () => {
    assert.deepEqual(WorkspaceMachinesSchema.parse({}), { enabled: false, enrollmentSeconds: 300, credentialSeconds: 300 });
    assert.equal(WorkspaceMachinesSchema.parse({ enabled: 'false' }).enabled, false);
  });
  it('permits activity tracking only for the approved private GUI profile', () => {
    const machine = { architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`,
      workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 2_147_483_648 };
    assert.equal(WorkspaceMachineProfileSchema.safeParse({ ...machine, guiProfile: 'gui-v1', guiActivityVersion: 1 }).success, true);
    assert.equal(WorkspaceMachineProfileSchema.safeParse({ ...machine, guiActivityVersion: 1 }).success, false);
    assert.equal(WorkspaceMachineProfileSchema.safeParse({ ...machine, guiProfile: 'gui-v1', guiActivityVersion: 2 }).success, false);
    assert.equal(WorkspaceMachineProfileSchema.parse(machine).guiActivityVersion, undefined);
  });
  it('requires a dedicated canonical 256-bit key and bounded credential lifetimes', () => {
    assert.equal(WorkspaceMachinesSchema.parse(enabled).enabled, true);
    for (const value of [{ enabled: true }, { ...enabled, authorityKey: 'secret' }, { ...enabled, authorityKey: `${key}\n` },
      { ...enabled, credentialSeconds: 301 }, { ...enabled, enrollmentSeconds: 601 }]) {
      assert.equal(WorkspaceMachinesSchema.safeParse(value).success, false);
    }
  });
  it('cannot capture ordinary runner/user upgrades or expose credentials in a URL', () => {
    for (const audience of ['bad', 'ws://machines.example/workspace-machines/connect', 'wss://machines.example/runner',
      'wss://secret@machines.example/workspace-machines/connect', 'wss://machines.example/workspace-machines/connect?token=secret',
      'wss://machines.example/workspace-machines/connect#fragment']) {
      assert.equal(WorkspaceMachinesSchema.safeParse({ ...enabled, audience }).success, false);
    }
  });
  it('allows only fixed machine resource/image policy and retains the local default', () => {
    const machine = { architecture: 'linux/amd64', supervisorImage: `sha256:${'a'.repeat(64)}`,
      workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 536_870_912 };
    assert.equal(WorkspaceMachineProfileSchema.safeParse(machine).success, true);
    for (const invalid of [{ ...machine, supervisorImage: 'untrusted:latest' }, { ...machine, dockerSocket: '/var/run/docker.sock' },
      { ...machine, architecture: 'linux/386' }, { ...machine, cpuMillis: 0 }, { ...machine, memoryBytes: 67_108_864 }]) {
      assert.equal(WorkspaceMachineProfileSchema.safeParse(invalid).success, false);
    }
    assert.equal(WorkspaceMachineProfileSchema.safeParse({ ...machine, memoryBytes: 134_217_728 }).success, true);
    assert.equal(WorkspaceMachinesSchema.safeParse({ ...enabled, callbackCaPem: 'PRIVATE KEY' }).success, false);
    const base = { database: { type: 'sqlite', sqlite: { filename: ':memory:' } }, cache: { redis: { enabled: false } } };
    const parsed = BackendConfigSchema.parse({ ...base, 'workspace-execution': { defaultProfile: 'local',
      profiles: { local: { provider: 'docker' }, vm: { provider: 'docker', machine } } } });
    assert.equal(parsed['workspace-execution']?.defaultProfile, 'local');
    assert.equal(parsed['workspace-machines'], undefined);
    assert.equal(BackendConfigSchema.safeParse({ ...base, 'workspace-execution': { defaultProfile: 'vm',
      profiles: { vm: { provider: 'aci', machine } } } }).success, false);
  });
});


describe('Initial native capacity composition opt-in', () => {
  it('preserves omitted configuration and defaults an explicit empty option to disabled', () => {
    assert.equal(WorkspaceMachinesSchema.parse({}).initialNativeCapacity, undefined);
    assert.deepEqual(WorkspaceMachinesSchema.parse({ initialNativeCapacity: {} }).initialNativeCapacity, { enabled: false });
  });
  it('requires machine management and rejects unsupported option keys', () => {
    assert.equal(WorkspaceMachinesSchema.safeParse({ initialNativeCapacity: { enabled: true } }).success, false);
    assert.equal(WorkspaceMachinesSchema.safeParse({ initialNativeCapacity: { enabled: false, renewal: true } }).success, false);
  });
});
