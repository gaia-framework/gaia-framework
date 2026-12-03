import assert from 'node:assert/strict';
import { MinimumWorkloadClock } from './MinimumWorkloadClock.js';

describe('Minimum qualification workload duration', () => {
  it('keeps working when wall time reaches 75 minutes before monotonic time', () => {
    let wall = 0, monotonic = 0n;
    const clock = new MinimumWorkloadClock(4_500_000, { wallNow: () => wall, monotonicNow: () => monotonic });
    wall = 4_500_006;
    monotonic = 4_499_988_272_900n;
    assert.equal(clock.remainingMs(), 12);
    wall += 12;
    monotonic += 12_000_000n;
    assert.equal(clock.remainingMs(), 0);
    assert(clock.snapshot().elapsedMs >= 4_500_000 && clock.snapshot().monotonicMs >= 4_500_000);
  });

  it('also waits for wall duration when the monotonic clock reaches the minimum first', () => {
    let wall = 0, monotonic = 0n;
    const clock = new MinimumWorkloadClock(1000, { wallNow: () => wall, monotonicNow: () => monotonic });
    wall = 980;
    monotonic = 1_005_000_000n;
    assert.equal(clock.remainingMs(), 20);
    wall = 1000;
    monotonic += 20_000_000n;
    assert.equal(clock.remainingMs(), 0);
    assert.throws(() => new MinimumWorkloadClock(0), /duration/);
  });
});
