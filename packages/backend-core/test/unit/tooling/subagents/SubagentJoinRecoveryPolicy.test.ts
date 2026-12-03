import assert from 'node:assert/strict';
import { pollRecoveredJoin, recoveryTimestampMilliseconds, standaloneJoinRecoveryDeadlineMs, type RecoveryDeadlineClock } from '../../../integration/subagents/support/diagnostics/SubagentJoinRecoveryPolicy.ts';

const runId = 'retained-parent';
const checkpointId = 'original-join';
const epoch = Date.parse('2026-10-25T23:27:58.409Z');
function observation(completed = false, completedAt: unknown = epoch + 59_999) {
  return {
    run: { id: runId, status: completed ? 'completed' : 'running', completedAt },
    lease: undefined,
    checkpoint: {
      id: checkpointId,
      kind: 'subagent_join',
      status: completed ? 'consumed' : 'executing',
      durableExecution: true,
      toolOutcomes: ['alpha', 'beta'].map(name => ({
        providerCallId: `${runId}:spawn:${name}`,
        toolName: 'subagent_spawn',
        executionStatus: 'succeeded',
        hasOutput: true
      }))
    },
    root: { rootRunId: runId, admissionCount: 2, activeCount: 0 }
  };
}
function fakeClock() {
  let now = 0;
  const sleeps: number[] = [];
  const clock: RecoveryDeadlineClock = {
    monotonicNow: () => now,
    epochNow: () => epoch + now,
    async sleep(milliseconds) {
      sleeps.push(milliseconds);
      now += milliseconds;
    }
  };

  return {
    clock, sleeps, now: () => now, advance(milliseconds: number) {
      now += milliseconds;
    }
  };
}

describe('Claimed join recovery deadline observation', () => {
  it('allows lease expiry and the next scan before the standalone completion window', async () => {
    const time = fakeClock();
    const timeoutMs = standaloneJoinRecoveryDeadlineMs({ leaseDurationMs: 60_000, recoveryIntervalMs: 30_000 });
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs,
      clock: time.clock,
      async observe() {
        return observation(time.now() >= 95_000, epoch + 95_000);
      }
    });

    assert.equal(timeoutMs, 150_000);
    assert.equal(result.completed, true);
    assert.equal(time.now(), 95_000);
  });

  it('still rejects completion after the lease, scan and execution allowance', async () => {
    const time = fakeClock();
    const timeoutMs = standaloneJoinRecoveryDeadlineMs({ leaseDurationMs: 60_000, recoveryIntervalMs: 30_000 });
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs,
      clock: time.clock,
      async observe() {
        time.advance(timeoutMs + 1);

        return observation(true, epoch + timeoutMs + 1);
      }
    });

    assert.equal(result.completed, false);
  });

  it('uses actual fixture timing and rejects invalid recovery timing', () => {
    assert.equal(standaloneJoinRecoveryDeadlineMs({ leaseDurationMs: 3000, recoveryIntervalMs: 500 }), 63_500);
    assert.throws(() => standaloneJoinRecoveryDeadlineMs({ leaseDurationMs: 0, recoveryIntervalMs: 500 }));
    assert.throws(() => standaloneJoinRecoveryDeadlineMs({ leaseDurationMs: 3000, recoveryIntervalMs: NaN }));
  });

  it('observes completion committed just before the unchanged deadline', async () => {
    const time = fakeClock();
    let reads = 0;
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        reads++;

        return observation(time.now() >= 59_999);
      }
    });

    assert.equal(result.completed, true);
    assert.equal(result.deadlineEpochMs, epoch + 60_000);
    assert.equal(time.now(), 60_000);
    assert.equal(reads, 61, 'Exactly one observation must follow the last bounded sleep');
  });

  it('clips the last sleep and accepts only a saved completion within the original bound', async () => {
    const time = fakeClock();
    let reads = 0;
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        reads++;
        time.advance(reads === 1 ? 59_900 : 10);

        return observation(reads === 2);
      }
    });

    assert.equal(result.completed, true);
    assert.deepEqual(time.sleeps, [100]);
    assert.equal(reads, 2);
    assert.equal(result.deadlineEpochMs, epoch + 60_000);
  });

  it('rejects a completion committed one millisecond after the deadline', async () => {
    const time = fakeClock();
    let reads = 0;
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        reads++;
        const final = time.now() >= 60_000;

        if (final) time.advance(2);

        return observation(final, epoch + 60_001);
      }
    });

    assert.equal(result.completed, false);
    assert.equal(reads, 61);
    assert.equal(time.sleeps.reduce((total, milliseconds) => total + milliseconds, 0), 60_000);
  });

  it('applies the cutoff when an ordinary observation itself crosses the deadline', async () => {
    const time = fakeClock();
    let reads = 0;
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        reads++;
        time.advance(60_001);

        return observation(true, epoch + 60_001);
      }
    });

    assert.equal(result.completed, false);
    assert.equal(reads, 1);
    assert.deepEqual(time.sleeps, []);
  });

  it('takes one final fresh observation when an earlier read returns stale state across the deadline', async () => {
    const time = fakeClock();
    let reads = 0;
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        reads++;

        if (reads === 1) time.advance(60_010);

        return observation(reads === 2);
      }
    });

    assert.equal(result.completed, true);
    assert.equal(reads, 2);
    assert.deepEqual(time.sleeps, []);
    assert.equal(result.deadlineEpochMs, epoch + 60_000);
  });

  it('rejects a truly late completion after an earlier stale read crosses the deadline', async () => {
    const time = fakeClock();
    let reads = 0;
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        reads++;

        if (reads === 1) time.advance(60_010);

        return observation(reads === 2, epoch + 60_001);
      }
    });

    assert.equal(result.completed, false);
    assert.equal(reads, 2);
    assert.deepEqual(time.sleeps, []);
  });

  it('rejects a future timestamp even when it falls inside the configured window', async () => {
    const time = fakeClock();
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        return observation(true, epoch + 1);
      }
    });

    assert.equal(result.completed, false);
  });

  for (const timeoutMs of [60_000, 120_000]) {
    it(`makes exactly one final incomplete observation at the unchanged ${timeoutMs} ms deadline`, async () => {
      const time = fakeClock();
      let reads = 0;
      const result = await pollRecoveredJoin({
        runId,
        checkpointId,
        timeoutMs,
        clock: time.clock,
        async observe() {
          reads++;

          return observation();
        }
      });

      assert.equal(result.completed, false);
      assert.equal(result.deadlineEpochMs, epoch + timeoutMs);
      assert.equal(time.now(), timeoutMs);
      assert.equal(reads, timeoutMs / 1000 + 1);
    });
  }

  const invalidFinalStates: Array<[string, (value: ReturnType<typeof observation>) => void]> = [
    ['failed Run', value => {
      value.run.status = 'failed';
    }],
    ['cancelled Run', value => {
      value.run.status = 'cancelled';
    }],
    ['wrong Run identity', value => {
      value.run.id = 'other';
    }],
    ['wrong checkpoint identity', value => {
      value.checkpoint.id = 'other';
    }],
    ['wrong checkpoint kind', value => {
      value.checkpoint.kind = 'execution';
    }],
    ['missing durable boundary', value => {
      value.checkpoint.durableExecution = false;
    }],
    ['completed Run with an executing checkpoint', value => {
      value.checkpoint.status = 'executing';
    }],
    ['wrong original tool identity', value => {
      value.checkpoint.toolOutcomes[0].providerCallId = 'other';
    }],
    ['wrong original tool name', value => {
      value.checkpoint.toolOutcomes[0].toolName = 'other';
    }],
    ['unfinished original outcome', value => {
      value.checkpoint.toolOutcomes[0].executionStatus = 'executing';
    }],
    ['missing original output', value => {
      value.checkpoint.toolOutcomes[0].hasOutput = false;
    }],
    ['wrong root identity', value => {
      value.root.rootRunId = 'other';
    }],
    ['duplicate admission', value => {
      value.root.admissionCount = 3;
    }],
    ['missing completion timestamp', value => {
      value.run.completedAt = undefined;
    }],
    ['malformed completion timestamp', value => {
      value.run.completedAt = 'invalid';
    }],
  ];

  for (const [name, change] of invalidFinalStates) {
    it(`rejects ${name} in the final observation`, async () => {
      const time = fakeClock();

      await assert.rejects(pollRecoveredJoin({
        runId,
        checkpointId,
        timeoutMs: 60_000,
        clock: time.clock,
        async observe() {
          const value = observation(time.now() >= 60_000);

          if (time.now() >= 60_000) change(value);

          return value;
        }
      }));
      assert.equal(time.now(), 60_000);
    });
  }

  it('rejects a completed Run whose original processing lease is still held', async () => {
    const time = fakeClock();
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        return { ...observation(time.now() >= 60_000), lease: { ownerId: 'old-owner' } };
      }
    });

    assert.equal(result.completed, false);
  });

  it('rejects a completed Run with an active retained assignment', async () => {
    const time = fakeClock();
    const result = await pollRecoveredJoin({
      runId,
      checkpointId,
      timeoutMs: 60_000,
      clock: time.clock,
      async observe() {
        const value = observation(time.now() >= 60_000);

        value.root.activeCount = 1;

        return value;
      }
    });

    assert.equal(result.completed, false);
  });

  it('accepts only exact SQLite epochs and PostgreSQL Date or canonical ISO timestamps', () => {
    for (const value of [epoch, new Date(epoch), new Date(epoch).toISOString()])
      assert.equal(recoveryTimestampMilliseconds(value), epoch);

    for (const value of [null, undefined, '', String(epoch), NaN, Infinity, epoch + 0.5, -1, new Date(NaN),
      '2026-02-30T00:00:00.000Z', '2026-10-25T23:27:58.409+00:00'])
      assert.throws(() => recoveryTimestampMilliseconds(value));
  });
});
