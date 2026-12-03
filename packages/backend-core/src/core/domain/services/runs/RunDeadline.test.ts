import assert from 'node:assert/strict';
import sinon from 'sinon';
import { scheduleRunDeadline } from './RunDeadline.js';

describe('Run deadlines', () => {
  it('does not overflow a multi-week deadline and remains cancellable', async () => {
    const clock = sinon.useFakeTimers({ now: 0 });

    try {
      let expired = false;
      const stop = scheduleRunDeadline(3_000_000_000, () => { expired = true; });
      await clock.tickAsync(2_147_483_647);
      assert.equal(expired, false);
      await clock.tickAsync(3_000_000_000 - 2_147_483_647);
      assert.equal(expired, true);
      stop();

      expired = false;
      const cancel = scheduleRunDeadline(Date.now() + 100, () => { expired = true; });
      cancel();
      await clock.tickAsync(200);
      assert.equal(expired, false);
    } finally {
      clock.restore();
    }
  });

  it('expires an elapsed persisted deadline before work starts', () => {
    let expired = false;
    scheduleRunDeadline(Date.now() - 1, () => { expired = true; })();
    assert.equal(expired, true);
  });
});
