import assert from 'node:assert/strict';
import { autonomousBackendLifetimeMs } from '../../../acceptance/runs/AutonomousBackendLifetime.ts';

describe('Autonomous backend child safety lifetime', () => {
  it('keeps the existing two-hour lifetime when no override is supplied', () => {
    assert.equal(autonomousBackendLifetimeMs(), 7_200_000);
  });

  it('allows explicit smoke lifetimes without changing the default for other children', () => {
    assert.equal(autonomousBackendLifetimeMs('1'), 1);
    assert.equal(autonomousBackendLifetimeMs('1500000'), 1_500_000);
    assert.equal(autonomousBackendLifetimeMs(), 7_200_000);
  });

  it('allows the five-hour fixture deadline and a ten-minute child shutdown margin', () => {
    const fiveHours = 5 * 60 * 60_000;
    const runDeadline = fiveHours + 30 * 60_000;
    const childLifetime = runDeadline + 10 * 60_000;
    assert.equal(autonomousBackendLifetimeMs(String(childLifetime)), 20_400_000);
  });

  it('accepts an explicit ten-hour child lifetime without implying qualification', () => {
    assert.equal(autonomousBackendLifetimeMs('36000000'), 36_000_000);
  });

  it('accepts the inclusive native timer ceiling', () => {
    assert.equal(autonomousBackendLifetimeMs('2147483647'), 2_147_483_647);
  });

  it('rejects malformed, nonpositive, unsafe and unbounded overrides', () => {
    for (const value of ['', '0', '-1', 'NaN', 'Infinity', '1.5', '1e3', ' 7200000', '7200000 ', '+7200000',
      '2147483648', '9007199254740992', '999999999999999999999']) {
      assert.throws(() => autonomousBackendLifetimeMs(value));
    }
  });
});
