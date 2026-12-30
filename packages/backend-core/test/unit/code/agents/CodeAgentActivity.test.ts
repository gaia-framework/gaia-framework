import assert from 'node:assert/strict';
import type { RunEvent } from '../../../../src/core/domain/models/runs/RunEvent.js';
import type { RunEventListener } from '../../../../src/core/domain/services/runs/RunEventBus.js';
import { finishActivity, startActivity } from '../../../../src/modules/code/domain/Activity.js';
import { AgentUpdates } from '../../../../src/infrastructure/code/agents/AgentActivity.js';

function event(runId: string, sequence: number, type: string, payload = {}): RunEvent {
  return { id: String(sequence), runId, sequence, type, payload, createdAt: new Date(sequence * 1000) };
}

function assignment(sequence: number, worker: string, run: string, status = 'queued') {
  return event('lead', sequence, sequence === 1 ? 'subagent.created' : 'subagent.updated', {
    subagent: {
      id: worker,
      latestRunId: run,
      latestRunStatus: status,
      name: 'Reviewer',
      model: 'test/reviewer',
      latestUpdate: 'Public result',
      task: 'Review edge cases',
      instructions: 'private instructions',
      conversationId: 'private conversation',
    },
  });
}

function budget(run: string, sequence: number, tokens = 123) {
  return event(run, sequence, 'run.context.usage', {
    usage: { inputTokens: tokens, windowTokens: 1000, reservedOutputTokens: 100, usableTokens: 900, accuracy: 'estimated' },
  });
}

describe('Code specialist activity', () => {
  it('shows live authorized usage, clears it after compaction, and keeps separate assignment contexts', async () => {
    const activity = startActivity('lead');
    const updates = new AgentUpdates();
    const listeners = new Map<string, RunEventListener>();
    let saves = 0;
    updates.connect({
      subscribe: async (id, listener) => {
        listeners.set(id, listener);
        return () => listeners.delete(id);
      },
    }, async (run, worker) => run === worker + '-run', () => saves++);

    const queued = assignment(1, 'one', 'one-run');
    queued.payload = { subagent: {
      id: 'one', name: 'Reviewer', latestRunId: 'one-run', latestRunStatus: 'queued',
      model: 'test/reviewer', task: 'Team task dates Review edge cases',
    } };
    assert.ok(updates.receive(activity, queued, true));
    assert.ok(!updates.receive(activity, queued, true));
    updates.receive(activity, assignment(2, 'two', 'two-run'), true);
    updates.receive(activity, assignment(3, 'three', 'unknown'), true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(listeners.size, 2);

    const first = listeners.get('one-run')!;
    const [one, two] = activity.agents!;
    assert.equal(one.status, 'queued');
    assert.equal(one.task, 'Review edge cases');
    assert.equal(one.summary, undefined);
    assert.equal(one.team, 'Agent team');
    assert.doesNotMatch(JSON.stringify(activity), /private/);
    first(budget('two-run', 6));
    first(budget('one-run', 2));
    first(budget('one-run', 1));
    first(event('one-run', 3, 'message.delta'));
    assert.equal(saves, 1);
    assert.equal(one.status, 'running');
    assert.equal(one.context?.inputTokens, 123);
    assert.equal(two.context, undefined);

    first(event('one-run', 4, 'run.context.compacted'));
    assert.equal(one.context, undefined);
    updates.receive(activity, assignment(4, 'one', 'one-run', 'completed'), true);
    assert.equal(listeners.size, 1);
    first(budget('one-run', 7));
    assert.equal(saves, 2);
    updates.disconnect();
    assert.equal(listeners.size, 0);

    await updates.budgets(activity, async (id, worker, after) => {
      assert.equal(after, worker === 'one' ? 4 : undefined);
      return [budget('foreign', 100), budget(id, 5), budget(id, 4, 200)];
    });
    assert.equal(activity.agents?.[0].summary, 'Public result');
    assert.equal(activity.agents?.[0].context?.inputTokens, 123);
    finishActivity(activity, 'stopped');
    assert.equal(activity.agents?.[0].status, 'completed');
    assert.equal(activity.agents?.[1].status, 'stopped');
    assert.ok(!updates.receive(activity, assignment(5, 'two', 'two-run', 'completed'), true));
  });

  it('separates a new assignment from the previous result and ignores a late context replay', async () => {
    const activity = startActivity('lead');
    const updates = new AgentUpdates();
    updates.receive(activity, assignment(1, 'one', 'first', 'completed'), false);
    const late = updates.budgets(activity, async () => [budget('first', 88)]);
    updates.receive(activity, assignment(2, 'one', 'second'), false);
    await late;
    assert.equal(activity.agents?.[0].context, undefined);
    assert.equal(activity.agents?.[0].summary, undefined);
    await updates.budgets(activity, async () => [budget('second', 1), budget('second', 2, 950)]);
    assert.equal(activity.agents?.[0].context, undefined);
    await updates.budgets(activity, async () => [budget('second', 3)]);
    assert.equal(activity.agents?.find((agent) => agent.id === 'one')?.context?.inputTokens, 123);
  });

  it('releases pending subscriptions even if the task ends while the bus is connecting', async () => {
    const activity = startActivity('lead');
    const updates = new AgentUpdates();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let closed = 0;
    updates.connect({
      subscribe: async () => {
        await pending;
        return () => { closed++; };
      },
    }, async () => true, () => assert.fail('stale save'));

    updates.receive(activity, assignment(1, 'one', 'one-run'), false);
    await Promise.resolve();
    updates.disconnect();
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(closed, 1);
  });
});
