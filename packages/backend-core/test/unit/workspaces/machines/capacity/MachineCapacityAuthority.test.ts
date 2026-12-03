import assert from 'node:assert/strict';
import { capacityAccounting, capacityInteger, assertLegacyCapacityEnsureAllowed } from '../../../../../src/modules/workspaces/domain/models/machines/MachineCapacityAuthority.js';

const empty = () => ({ policyPresent: false, statePresent: false,
  accounting: capacityAccounting({ heldGenerations: '0', cpuMillis: '0', memoryBytes: '0' }) });

describe('Closed machine capacity domain prerequisite', () => {
  it('preserves ordinary legacy ensure only without any closure or held history', () => {
    assert.doesNotThrow(() => assertLegacyCapacityEnsureAllowed('workspace.ensure', empty()));
  });
  it('refuses policy-only closure even without a valid state row', () => {
    assert.throws(() => assertLegacyCapacityEnsureAllowed('workspace.ensure', { ...empty(), policyPresent: true }), /prerequisites are closed/);
  });
  it('refuses pending, malformed or historical state presence rather than guessing an active phase', () => {
    assert.throws(() => assertLegacyCapacityEnsureAllowed('workspace.ensure', { ...empty(), statePresent: true }), /prerequisites are closed/);
  });
  it('charges a held generation without requiring a current revision or assignment label', () => {
    const accounting = capacityAccounting({ heldGenerations: '2', cpuMillis: '2000', memoryBytes: '1073741824' });
    assert.throws(() => assertLegacyCapacityEnsureAllowed('workspace.ensure', { ...empty(), accounting }), /prerequisites are closed/);
  });
  it('keeps aggregate memory above Number safe range exact', () => {
    const value = capacityAccounting({ heldGenerations: '40000', cpuMillis: '40000000', memoryBytes: '9007199254740993' });
    assert.equal(value.memoryBytes, 9007199254740993n);
  });
  it('rejects lossy, negative, fractional and ambiguous aggregate representations', () => {
    for (const value of [Number.MAX_SAFE_INTEGER + 1, -1, 1.5, '01', '1e3', '-1', null, undefined]) {
      assert.throws(() => capacityInteger(value), /Invalid exact/);
    }
  });
  it('rejects empty-count/nonzero-demand and positive-count/zero-demand inconsistencies', () => {
    for (const row of [{ heldGenerations: '0', cpuMillis: '1', memoryBytes: '0' },
      { heldGenerations: '1', cpuMillis: '0', memoryBytes: '1' }, { heldGenerations: '1', cpuMillis: '1', memoryBytes: '0' }]) {
      assert.throws(() => capacityAccounting(row), /Inconsistent/);
    }
  });
  it('does not convert a stop/delete/observe status into reservation release authority', () => {
    const boundary = { ...empty(), policyPresent: true, statePresent: true };
    for (const kind of ['workspace.stop', 'workspace.delete', 'workspace.observe']) {
      assert.doesNotThrow(() => assertLegacyCapacityEnsureAllowed(kind, boundary));
    }
    assert.deepEqual(boundary.accounting, { heldGenerations: 0n, cpuMillis: 0n, memoryBytes: 0n });
  });
});
