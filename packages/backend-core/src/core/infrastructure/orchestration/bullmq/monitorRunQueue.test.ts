import assert from 'node:assert/strict';
import sinon from 'sinon';
import { monitorRunQueue } from './monitorRunQueue.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';

describe('Run queue sampling', () => {
  afterEach(() => sinon.restore());

  function setup(enabled = true) {
    const clock = sinon.useFakeTimers({ now: 100000 });
    const queue = {
      getJobCounts: sinon.stub().resolves({ waiting: 2, delayed: 1, active: 4 }),
      getRanges: sinon.stub().resolves(['a', 'b']),
      toKey: (id: string) => 'job:' + id,
      closing: undefined,
    };
    const setGauge = sinon.spy();
    const warn = sinon.spy();
    const hget = sinon.stub().callsFake(async (key: string) => key === 'job:a' ? '99000' : '70000');
    const stop = monitorRunQueue(queue, { hget }, { isEnabled: () => enabled, setGauge } as unknown as MetricsService,
      { warn } as unknown as LoggerService, 'interactive', 'test');

    return { clock, queue, setGauge, warn, stop, hget };
  }

  it('refreshes age while idle, compares queue heads and stops polling after shutdown', async () => {
    const { clock, queue, setGauge, stop, hget } = setup();
    await clock.tickAsync(0);
    sinon.assert.calledWith(setGauge, 'run_queue_depth', 3);
    sinon.assert.calledWith(setGauge, 'run_active_count', 4);
    sinon.assert.calledWith(setGauge, 'run_oldest_queued_age_ms', 30000);
    sinon.assert.calledWith(hget, 'job:b', 'timestamp');
    await clock.tickAsync(15000);
    sinon.assert.calledWith(setGauge, 'run_oldest_queued_age_ms', 45000);
    sinon.assert.calledWith(setGauge, 'run_queue_sample_timestamp_seconds', 115);
    stop();
    await clock.tickAsync(30000);
    sinon.assert.calledTwice(queue.getJobCounts);
  });

  it('does not accumulate work or publish a stale sample while Redis is unavailable', async () => {
    const { clock, queue, setGauge, warn, stop } = setup();
    await clock.tickAsync(0);
    setGauge.resetHistory();
    let resolve!: (counts: object) => void;
    queue.getJobCounts.returns(new Promise<object>(done => { resolve = done; }));
    await clock.tickAsync(45000);
    sinon.assert.calledTwice(queue.getJobCounts);
    resolve({ active: 0 });
    await clock.tickAsync(0);
    sinon.assert.notCalled(setGauge);
    queue.getJobCounts.rejects(new Error('private'));
    await clock.tickAsync(30000);
    sinon.assert.calledOnce(warn);
    assert(!JSON.stringify(warn.args).includes('private'));
    stop();
  });

  it('discards incomplete queue heads and missing timestamps instead of understating age', async () => {
    const { clock, queue, setGauge, stop, hget } = setup();
    await clock.tickAsync(0);
    setGauge.resetHistory();

    queue.getRanges.resolves(['a']);
    await clock.tickAsync(15000);
    queue.getRanges.resolves(['a', 'b']);
    hget.withArgs('job:b', 'timestamp').resolves(null);
    await clock.tickAsync(15000);

    sinon.assert.notCalled(setGauge);
    stop();
  });

  it('does not read Redis with telemetry off', async () => {
    const { clock, queue, stop } = setup(false);
    await clock.tickAsync(30000);
    sinon.assert.notCalled(queue.getJobCounts);
    stop();
  });
});
