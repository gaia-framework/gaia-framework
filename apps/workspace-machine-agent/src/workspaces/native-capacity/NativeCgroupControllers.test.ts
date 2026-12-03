import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCgroupControllerEnableCommand, nativeCgroupControllerBootConfiguration,
  parseNativeCgroupControllers, requireCompleteNativeCgroupControllers } from './NativeCgroupControllers.js';

const full = 'cpuset cpu io memory hugetlb pids rdma misc';
test('native preparation enables only missing controllers and an already complete set needs no write', () => {
  assert.equal(nativeCgroupControllerEnableCommand(full, 'cpuset cpu io memory pids'), '+hugetlb +rdma +misc\n');
  assert.equal(nativeCgroupControllerEnableCommand(full, full), undefined);
  requireCompleteNativeCgroupControllers(full, full);
  assert.throws(() => requireCompleteNativeCgroupControllers(full, 'cpuset cpu io memory pids'));
});
test('controller validation refuses unsupported, duplicate, foreign, missing-required and oversized input', () => {
  for (const value of [full + ' invented', full + ' cpu', full + '\0', 'a'.repeat(4097)]) assert.throws(() => parseNativeCgroupControllers(value));
  assert.throws(() => nativeCgroupControllerEnableCommand('cpu memory', 'cpu memory'));
  assert.throws(() => nativeCgroupControllerEnableCommand('cpu memory pids', full));
  assert.throws(() => requireCompleteNativeCgroupControllers(full, ''));
});
test('complete validation preserves kernel order and never rewrites historical digest inputs', () => {
  const reversed = full.split(' ').reverse().join(' ');
  requireCompleteNativeCgroupControllers(full, reversed);
  assert.deepEqual(parseNativeCgroupControllers(reversed), full.split(' ').reverse());
  assert.equal(nativeCgroupControllerEnableCommand(full, 'cpu memory pids'), '+cpuset +io +hugetlb +rdma +misc\n');
});
test('owned standard boot configuration is fixed-path additive and contains the whole available set', () => {
  assert.equal(nativeCgroupControllerBootConfiguration(full),
    '# GAIA native capacity: additive root controllers before ordinary service startup.\n'
      + 'w /sys/fs/cgroup/cgroup.subtree_control - - - - +cpuset +cpu +io +memory +hugetlb +pids +rdma +misc\n');
  assert.throws(() => nativeCgroupControllerBootConfiguration('cpu memory'));
});
