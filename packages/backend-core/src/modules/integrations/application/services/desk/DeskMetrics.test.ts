import { expect } from 'chai';
import { rejects } from 'node:assert/strict';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { observeDesk, type DeskMeters } from './DeskMetrics.js';

describe('Desk operational signals', () => {
  it('does not expose content and preserves failed and uncertain outcomes', async () => {
    const samples: unknown[] = [];
    const meters: DeskMeters = {
      incrementCounter: (name, _, labels) => { samples.push({ name, labels }); },
      recordHistogram: (_name, value, labels) => {
        expect(value).to.be.at.least(0);
        samples.push(labels);
      },
    };
    const secret = 'owner@example.org';
    const error = new AppError(409, secret);
    await rejects(observeDesk(meters, 'decision', () => Promise.reject(error)), error);
    const result = await observeDesk(meters, 'decision', () => Promise.resolve(secret), () => 'unknown');
    expect(result).to.equal(secret);
    expect(JSON.stringify(samples)).to.include('conflict').and.include('unknown').and.not.include(secret);
  });

  it('cannot convert a completed operation into a retry when telemetry is unavailable', async () => {
    const fail = () => { throw new Error('offline'); };
    const meters = { incrementCounter: fail, recordHistogram: fail };
    expect(await observeDesk(meters, 'decision', async () => true)).to.equal(true);
  });
});
