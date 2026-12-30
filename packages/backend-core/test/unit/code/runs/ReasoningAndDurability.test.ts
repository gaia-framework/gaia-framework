import assert from 'node:assert/strict';
import sinon from 'sinon';
import { resolveRunExecutionSettings } from '../../../../src/core/application/services/runs/ResolveRunExecutionSettings.js';
import { ToolRoundBudget } from '../../../../src/core/domain/services/runs/ToolRoundBudget.js';
import { CodeReasoning } from '../../../../src/infrastructure/code/runs/CodeReasoning.js';
import {
  cancelCodeRun,
  RunPausedError,
  waitForCodeRun,
} from '../../../../src/infrastructure/code/runs/WaitForCodeRun.js';
import type { LLMInfo } from '../../../../src/core/domain/models/llms/LLMInfo.js';

describe('Code cancellation confirmation', () => {
  const accepted = async () => ({ runId: 'original', status: 'cancelling' as const });

  it('keeps stopping while the durable worker is still active', async () => {
    const read = sinon.stub();
    read.onFirstCall().resolves({ id: 'original', status: 'running' });
    read.onSecondCall().resolves({ id: 'original', status: 'cancelled' });

    assert.equal(await cancelCodeRun('original', accepted, read), true);
    assert.equal(read.callCount, 2);
  });

  it('checks the durable state if both cancellation receipts were lost', async () => {
    const cancel = sinon.stub().rejects(new Error('Lost receipt'));
    const read = sinon.stub().resolves({ id: 'original', status: 'cancelled' });

    assert.equal(await cancelCodeRun('original', cancel, read), true);
    assert.equal(cancel.callCount, 2);
    assert.equal(read.callCount, 1);
  });

  it('cannot confirm a different run or a stalled read', async () => {
    const other = sinon.stub().resolves({ id: 'next', status: 'cancelled' });
    assert.equal(await cancelCodeRun('original', accepted, other), false);

    const stalled = () => new Promise<never>(() => {});
    assert.equal(await cancelCodeRun('original', accepted, stalled, AbortSignal.timeout(50)), false);
  });
});

describe('Code reasoning selection', () => {
  const choices: Record<string, LLMInfo['supportedReasoningEfforts']> = {
    'test/large': ['none', 'high', 'xhigh'],
    'test/limited': ['minimal', 'low'],
  };

  it('coalesces lookups, keeps exact model boundaries and excludes unknown capabilities', async () => {
    const getModelInfo = sinon.spy(async (id: string) => ({
      id,
      displayName: id,
      providerModel: id,
      provider: 'test',
      type: 'llm' as const,
      supportedReasoningEfforts: choices[id],
    }));
    const catalog = new CodeReasoning(() => ({ getModelInfo }));
    const models = ['test/large', 'test/limited', 'test/other'];
    const [caps, effort] = await Promise.all([
      catalog.capabilities(models),
      catalog.select(models[0], 'xhigh'),
    ]);
    assert.deepEqual(caps, choices);
    assert.equal(getModelInfo.callCount, 3);
    assert.equal(effort, 'xhigh');
    assert.equal(await catalog.select(models[0], 'none'), 'none');
    assert.equal(await catalog.select(models[0], null), undefined);
    assert.equal(await catalog.select(models[0], undefined), undefined);
    for (const value of ['xhigh', 'high', 'max', 'auto', '', [], 0]) {
      await assert.rejects(catalog.select(models[1], value), { status: 422 });
    }
    await assert.rejects(catalog.select(models[2], 'low'), { status: 422 });
  });

  it('retries a stalled shared lookup and ignores its late response', async () => {
    const clock = sinon.useFakeTimers();
    try {
      const id = 'test/limited';
      const info = {
        id, displayName: id, provider: 'test', providerModel: id, type: 'llm' as const,
      };
      let release!: () => void;
      const stalled = new Promise<void>((resolve) => { release = resolve; });
      const getModelInfo = sinon.stub();
      getModelInfo.onFirstCall().returns(stalled.then(() => ({ ...info, supportedReasoningEfforts: ['high'] })));
      getModelInfo.onSecondCall().resolves({ ...info, supportedReasoningEfforts: ['low'] });
      const catalog = new CodeReasoning(() => ({ getModelInfo }));
      const capabilities = catalog.capabilities([id]);
      const selection = assert.rejects(catalog.select(id, 'low'), { status: 503 });

      await clock.tickAsync(2001);
      await selection;
      assert.deepEqual(await capabilities, {});
      assert.equal(await catalog.select(id, 'low'), 'low');

      release();
      await clock.tickAsync(0);
      assert.deepEqual(await catalog.capabilities([id]), { [id]: ['low'] });
      assert.equal(getModelInfo.callCount, 2);
    } finally {
      clock.restore();
    }
  });

  it('leaves the default usable through an unavailable provider and refreshes on recovery', async () => {
    let offline = true;
    const catalog = new CodeReasoning(() => ({
      getModelInfo: async (id) => {
        if (offline) throw new Error('provider unavailable');
        return {
          id,
          displayName: id,
          provider: 'test',
          providerModel: id,
          type: 'llm',
          supportedReasoningEfforts: ['low'],
        };
      },
    }));
    assert.deepEqual(await catalog.capabilities(['test/limited']), {});
    assert.equal(await catalog.select('test/limited', null), undefined);
    await assert.rejects(catalog.select('test/limited', 'low'), { status: 503 });
    offline = false;
    assert.equal(await catalog.select('test/limited', 'low'), 'low');
  });
});

describe('Code durable run observation', () => {
  it('keeps an uncapped tool budget after resume unless the deployment sets a limit', () => {
    const defaults = resolveRunExecutionSettings({ durable: true });
    assert.equal(defaults.maxDurationMs, null);
    assert.equal(defaults.maxToolCallRounds, null);
    const budget = new ToolRoundBudget(defaults.maxToolCallRounds);
    for (let i = 0; i < 10000; i++) budget.consume();
    const resumed = new ToolRoundBudget(defaults.maxToolCallRounds, budget.consumed);
    resumed.consume();
    assert.equal(resumed.consumed, 10001);
    assert.equal(resumed.remaining, Infinity);

    const limits = resolveRunExecutionSettings(
      { durable: true },
      {
        maximumToolCallRounds: 4,
        maximumDurationMs: 60000,
      },
    );
    assert.equal(limits.maxDurationMs, 60000);
    assert.throws(() => new ToolRoundBudget(limits.maxToolCallRounds, 4).consume());
  });

  const auth = () => {};
  const signal = new AbortController().signal;

  it('survives a long quiet run and temporary status outages without resubmitting work', async () => {
    const clock = sinon.stub(Date, 'now').returns(100);
    let polls = 0;
    try {
      await waitForCodeRun(
        async () => {
          polls++;
          if (polls === 1) throw Object.assign(new Error('unavailable'), { status: 503 });
          if (polls === 2) {
            clock.returns(100 + 72 * 3600 * 1000);
            return { status: 'running' };
          }
          return { status: 'completed' };
        },
        auth,
        signal,
      );
      assert.equal(polls, 3);
    } finally {
      clock.restore();
    }
  });

  it('honors administrator deadlines and does not mistake a delayed completed observation for a timeout', async () => {
    const clock = sinon.stub(Date, 'now');
    try {
      for (const status of ['running', 'completed'] as const) {
        clock.returns(0);
        const wait = waitForCodeRun(
          async () => {
            clock.returns(90000);
            return { status };
          },
          auth,
          signal,
          60,
        );
        if (status === 'completed') await wait;
        else await assert.rejects(wait, /configured time limit/);
      }
    } finally {
      clock.restore();
    }
  });

  it('stops for cancellation, lost authorization or explicit recovery and budget gates', async () => {
    const denied = () => {
      throw new Error('revoked');
    };
    const read = sinon.stub().resolves({ status: 'running' });
    await assert.rejects(waitForCodeRun(read, denied, signal), /revoked/);
    await assert.rejects(waitForCodeRun(read, auth, AbortSignal.abort()), { name: 'AbortError' });
    assert.equal(read.callCount, 0);
    for (const statusDetail of ['waiting_for_recovery', 'waiting_for_budget'] as const) {
      await assert.rejects(
        waitForCodeRun(async () => ({ status: 'running', statusDetail }), auth, signal),
        RunPausedError,
      );
    }
    const unauthorized = Object.assign(new Error('authorization'), { status: 401 });
    await assert.rejects(
      waitForCodeRun(
        async () => {
          throw unauthorized;
        },
        auth,
        signal,
      ),
      { status: 401 },
    );
  });
});
