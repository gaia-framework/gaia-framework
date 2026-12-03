import assert from 'node:assert/strict';
import test from 'node:test';
import { activeCapacityValueDigest } from '@gaia-framework/workspace-machine-protocol';
import { nativeActorImmutable, normalizeOriginalNativeContainerMounts } from '../LinuxMachineCapacityConfinement.js';

test('native cgroup v2 actor preserves its complete immutable inspect across the Docker OOM flag transition', () => {
  const row = { Id: 'a'.repeat(64), Created: '2026-11-13T18:00:00Z', Image: 'sha256:' + 'b'.repeat(64),
    Config: { Cmd: ['node', 'main.js'] }, HostConfig: { Memory: 1073741824, OomKillDisable: false, CapDrop: ['ALL'] } };
  const expected = activeCapacityValueDigest(row);
  assert.equal(nativeActorImmutable(row), expected);
  const started = { ...row, HostConfig: { ...row.HostConfig, OomKillDisable: null } };
  assert.equal(nativeActorImmutable(started), expected);
  for (const OomKillDisable of [true, undefined, 0, 'false', {}]) {
    assert.throws(() => nativeActorImmutable({ ...row, HostConfig: { ...row.HostConfig, OomKillDisable } }));
  }
  assert.throws(() => nativeActorImmutable({ ...row, HostConfig: { Memory: row.HostConfig.Memory } }));
  assert.notEqual(nativeActorImmutable({ ...started, HostConfig: { ...started.HostConfig, Memory: 0 } }), expected);
  assert.notEqual(nativeActorImmutable({ ...started, HostConfig: { ...started.HostConfig, CapDrop: [] } }), expected);
  assert.notEqual(nativeActorImmutable({ ...started, Config: { Cmd: ['main.js', 'node'] } }), expected);
});

function fixture() {
  return { Id: 'a'.repeat(64),Config: { Cmd: ['node','main.js','first','second'] },HostConfig: { Dns: ['first','second'] },
    Mounts: [
      { Type: 'bind',Source: '/srv/managed/files',Destination: '/workspace',RW: true,Propagation: 'rprivate',Opaque: { keep: 'all' } },
      { Type: 'bind',Source: '/srv/managed/home',Destination: '/home/node',RW: true,Propagation: 'rprivate' },
      { Type: 'bind',Source: '/srv/managed/socket',Destination: '/run/gaia',RW: true,Propagation: 'rprivate' },
    ],State: { Running: false,Pid: 0,Status: 'exited' } };
}
const digest = (row: Record<string,unknown>) => activeCapacityValueDigest([normalizeOriginalNativeContainerMounts(row)]);

test('real unordered Docker mount permutations produce the same full native inventory commitment without changing the input', () => {
  const original = fixture(), before = structuredClone(original), swapped = fixture();
  swapped.Mounts = [swapped.Mounts[2],swapped.Mounts[0],swapped.Mounts[1]];
  assert.notEqual(activeCapacityValueDigest([original]),activeCapacityValueDigest([swapped]));
  assert.equal(digest(original),digest(swapped));
  const normalized = normalizeOriginalNativeContainerMounts(original);
  assert.deepEqual(original,before);
  assert.deepEqual((normalized.Mounts as typeof original.Mounts).map(value => value.Destination),['/home/node','/run/gaia','/workspace']);
  assert.equal(normalized.Config,original.Config); assert.equal(normalized.HostConfig,original.HostConfig);
  assert((normalized.Mounts as typeof original.Mounts).every(value => original.Mounts.includes(value)));
});
test('normalizing mount order preserves genuine changes and all semantically ordered argument/other array fields', () => {
  const expected = digest(fixture());
  const changes: ((row: ReturnType<typeof fixture>) => void)[] = [
    row => { row.Mounts[0].Source = '/srv/foreign/files'; },
    row => { row.Mounts[0].RW = false; },
    row => { row.Mounts[0].Propagation = 'shared'; },
    row => { row.Mounts[0].Opaque = { keep: 'changed' }; },
    row => { row.State.Pid = 12; },
    row => { row.Config.Cmd.reverse(); },
    row => { row.HostConfig.Dns.reverse(); },
  ];
  for (const change of changes) { const row = fixture(); change(row); assert.notEqual(digest(row),expected); }
});
test('native inventory refuses absent/malformed/duplicate destinations instead of sorting away ambiguity', () => {
  for (const Mounts of [undefined,null,{},[null],[{}],[{ Destination: '' }],[{ Destination: 'relative' }],
    [{ Destination: '/workspace/../home' }],[{ Destination: '/workspace\0' }],[{ Destination: '/workspace\n' }],
    [{ Destination: '/workspace' },{ Destination: '/workspace' }]]) {
    assert.throws(() => normalizeOriginalNativeContainerMounts({ ...fixture(),Mounts }));
  }
  assert.deepEqual(normalizeOriginalNativeContainerMounts({ ...fixture(),Mounts: [] }).Mounts,[]);
});
