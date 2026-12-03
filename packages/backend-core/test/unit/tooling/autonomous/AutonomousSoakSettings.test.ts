import assert from 'node:assert/strict';
import { autonomousSoakSettings, spacedCredentialRenewals } from '../../../acceptance/runs/AutonomousSoakSettings.ts';

describe('Autonomous soak qualification settings', () => {
  it('preserves the existing ninety-minute profile and its bounded deadline', () => {
    assert.deepEqual(autonomousSoakSettings(false), {
      smoke: false, durationMs: 5_400_000, deadlineMs: 7_200_000, modelPacingMs: 90_000, minimumRenewals: 1,
    });
  });

  it('paces a five-hour workload within the same sixty monitoring opportunities and checks repeated renewal', () => {
    const settings = autonomousSoakSettings(false, '300');
    assert.equal(settings.durationMs, 18_000_000);
    assert.equal(settings.deadlineMs, 19_800_000);
    assert.equal(settings.modelPacingMs, 300_000);
    assert.equal(settings.durationMs / settings.modelPacingMs, 60);
    assert.equal(settings.minimumRenewals, 4);
  });

  it('keeps smoke rehearsal short and does not qualify real credential renewal', () => {
    assert.deepEqual(autonomousSoakSettings(true, '300'), {
      smoke: true, durationMs: 20_000, deadlineMs: 900_000, modelPacingMs: 0, minimumRenewals: 0,
    });
  });

  it('paces six hours within the same request opportunities and permits requiring all six renewal periods', () => {
    const settings = autonomousSoakSettings(false, '360', '6');
    assert.equal(settings.durationMs, 21_600_000);
    assert.equal(settings.deadlineMs, 23_400_000);
    assert.equal(settings.modelPacingMs, 360_000);
    assert.equal(settings.durationMs / settings.modelPacingMs, 60);
    assert.equal(settings.minimumRenewals, 6);
    assert.equal(autonomousSoakSettings(false, '360').minimumRenewals, 5);
    assert.throws(() => autonomousSoakSettings(false, '360', '4'));
  });

  it('rejects malformed, too-short and unbounded paid durations before starting infrastructure', () => {
    for (const value of ['', 'NaN', 'Infinity', '0', '-1', '89', '90.5', '361', '1e3', ' 300', '999999999999999999999']) {
      assert.throws(() => autonomousSoakSettings(false, value));
    }
  });

  it('counts independent renewal periods rather than duplicate successful requests', () => {
    const minute = 60_000;
    assert.equal(spacedCredentialRenewals([59, 59, 60, 61].map(time => time * minute)), 1);
    assert.equal(spacedCredentialRenewals([295, 59, 118, 177, 236, 236].map(time => time * minute)), 5);
    assert.equal(spacedCredentialRenewals([]), 0);
    assert.throws(() => spacedCredentialRenewals([Number.NaN]));
  });

  it('enforces a stronger two-hour renewal requirement before success cleanup', () => {
    const settings = autonomousSoakSettings(false, '120', '2');
    assert.equal(settings.durationMs, 7_200_000);
    assert.equal(settings.deadlineMs, 9_000_000);
    assert.equal(settings.minimumRenewals, 2);
    assert.equal(autonomousSoakSettings(false, '120').minimumRenewals, 1);
  });

  it('rejects malformed or weaker renewal overrides', () => {
    for (const count of ['', 'NaN', 'Infinity', '0', '-1', '1.5', '1e2', ' 2', '999999999999999999999']) {
      assert.throws(() => autonomousSoakSettings(false, '120', count));
    }

    assert.throws(() => autonomousSoakSettings(false, '300', '3'));
    assert.throws(() => autonomousSoakSettings(true, '120', '2'));
  });
});
