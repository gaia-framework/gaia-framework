import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Journal } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { ToolTrace } from '../../../../src/infrastructure/code/runs/ToolActivity.js';
import { addActivity, finishActivity, startActivity } from '../../../../src/modules/code/domain/Activity.js';
import type { Task } from '../../../../src/modules/code/domain/Session.js';
import { RunActivity } from '../../../../src/infrastructure/code/runs/RunActivity.js';

function fixture(model = 'openai/demo') {
  const activity = startActivity('attempt');
  const task: Task = {
    id: 'demo',
    title: 'Review',
    owner: 'user',
    version: 1,
    targetId: 'repo',
    repository: 'Demo',
    branch: 'main',
    host: 'managed',
    updatedAt: activity.startedAt,
    state: 'running',
    message: '',
    policy: 'test',
    run: 'run-id',
    model,
    history: [{ prompt: 'Check', activity }],
    checkpoints: [],
    comments: [],
  };
  const observer = new RunActivity(task, task.run!);
  const send = (sequence: number, type: string, payload: unknown = {}, runId = 'run-id') =>
    observer.receive({
      id: String(sequence),
      sequence,
      type,
      runId,
      payload,
      createdAt: new Date(Date.parse(activity.startedAt) + sequence * 100),
    });
  return { task, activity, send };
}

describe('Public coding turn activity', () => {
  it('orders context snapshots around compaction, recovery and unavailable counts', () => {
    const { send, activity } = fixture();
    const usage = {
      inputTokens: 68,
      windowTokens: 120,
      reservedOutputTokens: 20,
      usableTokens: 100,
      accuracy: 'estimated',
    };
    assert.ok(send(1, 'run.context.usage', { usage }));
    assert.equal(activity.context?.inputTokens, 68);
    assert.ok(send(4, 'run.context.compacted'));
    assert.equal(Boolean(activity.context), false);
    assert.ok(!send(2, 'run.context.usage', { usage }));
    assert.ok(send(6, 'run.context.usage', { usage: { ...usage, inputTokens: 19, accuracy: 'measured' } }));
    assert.ok(send(3, 'run.context.compacted'));
    assert.equal(activity.context?.inputTokens, 19);
    assert.ok(send(7, 'run.context.usage', { usage: { ...usage, usableTokens: 101 } }));
    assert.equal(Boolean(activity.context), false);
    assert.ok(send(8, 'run.context.usage', { usage }));
    assert.ok(send(9, 'run.context.usage', { usage: null }));
    assert.equal(Boolean(activity.context), false);
  });

  it('keeps each patch and command separate, scoped, redacted and lazy across reload', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gaia-tools-'));
    const journal = new Journal(dir);
    try {
      const { task, activity } = fixture();
      task.message = 'Editing the checkout';
      const saved = new ToolTrace(task, journal, 'edit', 'src/a.ts');
      assert.equal(journal.get(task.owner, task.id).history[0].activity?.entries[0].state, 'running');
      saved.edited('red\nblue\n', 'green\nblue\n');
      saved.finish(false, false);
      const command = new ToolTrace(task, journal, 'check', undefined, 'node --token=private');
      command.checked({
        name: 'node --token=private',
        output: [
          'Authorization: Bearer sensitive',
          'api_key' + ' '.repeat(12000) + '= "private secret"',
          'token' + '\t'.repeat(12000) + ',',
          'password  hidden',
          'x'.repeat(70000),
        ].join('\n'),
        status: 'failed',
      });
      command.finish(false, false);
      const loaded = journal.get(task.owner, task.id);
      const [edit, run] = activity.entries;
      assert.equal(edit.additions, 1);
      assert.equal(edit.deletions, 1);
      assert.equal(run.state, 'failed');
      assert.doesNotMatch(JSON.stringify(loaded), /private|sensitive|green/);
      const diff = journal.activityDetail(loaded, edit.id!);
      assert.match(diff.patch!, /-red\n\+green/);
      assert.throws(() => journal.activityDetail({ ...loaded, id: 'other' }, edit.id!));
      assert.throws(() => journal.activityDetail({ ...loaded, history: [] }, edit.id!));
      const result = journal.activityDetail(loaded, run.id!);
      assert.doesNotMatch(result.output!, /sensitive|private|hidden/);
      assert.match(result.output!, /password {2}\[redacted\]/);
      assert.ok(result.truncated);
    } finally {
      journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caps renewal, retains original proof age and never revives an expired or revoked key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gaia-renew-'));
    const journal = new Journal(dir);
    try {
      const login = new Date(Date.now() - 900000);
      const pair = journal.issue('owner', 'access', 'policy', 'session', 60, login, { renewalSeconds: 120 });
      assert.equal(pair.renewable, true);
      assert.equal(journal.renew(pair.token, 60, false).expiresAt, pair.expiresAt);
      const result = journal.renew(pair.token, 3600, true);
      assert.equal(result.renewable, false);
      assert.equal(Date.parse(result.expiresAt), Date.parse(pair.expiresAt) + 60000);
      assert.deepEqual(journal.credential(pair.token, 'access').authenticatedAt, login);
      journal.revoke(pair.token);
      assert.throws(() => journal.renew(pair.token, 60, true));
      const expired = journal.issue('owner', 'access', 'policy', 'session', -1, login, { renewalSeconds: 600 });
      assert.throws(() => journal.renew(expired.token, 60, true));
      const legacy = journal.issue('owner', 'access');
      assert.equal(journal.renew(legacy.token, 3600, true).expiresAt, legacy.expiresAt);
    } finally {
      journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps completed summaries and commentary once in chronological order across replay', () => {
    const { send, activity } = fixture();
    const summary = {
      summarySource: 'responses',
      contentItemId: 'gaia_reasoning_1',
      text: 'Checked both layouts.',
    };
    const update = {
      message: {
        role: 'assistant',
        content: [
          { type: 'intermediate_text', text: 'The desktop layout passed.' },
          { type: 'text', text: 'An answer' },
          { type: 'tool_invocation', input: 'no' },
        ],
      },
    };
    assert.equal(send(4, 'message.intermediate.completed', update), true);
    assert.equal(send(4, 'message.intermediate.completed', update), false);
    assert.equal(send(2, 'message.reasoning_text.done', summary), true);
    assert.equal(send(5, 'message.reasoning_text.done', summary), false);
    assert.equal(
      send(7, 'message.reasoning_text.done', {
        ...summary,
        contentItemId: 'gaia_reasoning_2',
        text: 'Tested another size.',
      }),
      true,
    );
    assert.deepEqual(
      activity.entries.map((e) => [e.kind, e.text]),
      [
        ['reasoning', summary.text],
        ['progress', 'The desktop layout passed.'],
        ['reasoning', 'Tested another size.'],
      ],
    );
  });

  it('ignores unrelated runs, malformed items, unsupported providers, raw deltas and tool contents', () => {
    const { send, activity, task } = fixture('other/unknown');
    const payload = { contentItemId: 'gaia_reasoning_1', text: 'private' };
    assert.equal(send(1, 'message.reasoning_text.done', payload), false);
    task.model = 'openai/test';
    assert.equal(send(2, 'message.reasoning_text.done', { text: 'private' }), false);
    assert.equal(send(3, 'message.reasoning_text.done', payload, 'other'), false);
    assert.equal(send(4, 'message.reasoning_text.delta', payload), false);
    assert.equal(send(5, 'message.tool_invocation.updated', payload), false);
    assert.equal(
      send(6, 'message.intermediate.completed', {
        message: { role: 'user', content: [{ type: 'intermediate_text', text: 'private' }] },
      }),
      false,
    );
    task.state = 'stopped';
    assert.equal(send(7, 'message.reasoning_text.done', payload), false);
    assert.deepEqual(activity.entries, []);
  });

  it('preserves separate summaries with identical text while ignoring replays', () => {
    const { send, activity } = fixture('openai/demo');
    const event = { contentItemId: 'gaia_reasoning_1', text: 'Checking.', summarySource: 'responses' };
    assert.equal(send(1, 'message.reasoning_text.done', event), true);
    assert.equal(send(2, 'message.reasoning_text.done', event), false);
    assert.equal(
      send(3, 'message.reasoning_text.done', { ...event, contentItemId: 'gaia_reasoning_2' }),
      true,
    );
    assert.equal(activity.entries.length, 2);
  });

  it('requires a Responses summary from a supported provider, including Azure', () => {
    const { send, activity, task } = fixture('azure/model');
    const item = { contentItemId: 'gaia_reasoning_1', text: 'Checked both layouts.' };
    assert.equal(send(1, 'message.reasoning_text.done', item), false);
    assert.equal(send(2, 'message.reasoning_text.done', { ...item, summarySource: 'responses' }), true);
    task.model = 'other/demo';
    assert.equal(
      send(3, 'message.reasoning_text.done', { ...item, summarySource: 'responses', text: 'other' }),
      false,
    );
    assert.equal(activity.entries.length, 1);
  });

  it('preserves replay order at identical timestamps and recovers a success preceding a newer skip', () => {
    const { send, activity, task } = fixture();
    addActivity(activity, 'progress', 'Second', activity.startedAt, 2);
    addActivity(activity, 'progress', 'First', activity.startedAt, 1);
    assert.deepEqual(
      activity.entries.map((entry) => entry.text),
      ['First', 'Second'],
    );
    send(7, 'run.context.compacting');
    send(5, 'run.context.compacted');
    assert.equal(task.compaction?.state, 'compacting');
    send(8, 'run.context.skipped');
    assert.equal(task.compaction?.at, activity.entries[2].at);
    send(6, 'run.context.compacted');
    assert.equal(task.compaction?.at, activity.entries[3].at);
    assert.equal(activity.entries.length, 4);
  });

  it('persists completed compaction on its original turn, never publishes a skipped attempt', () => {
    const { send, activity, task } = fixture();
    send(1, 'run.context.compacting');
    assert.equal(task.compaction?.state, 'compacting');
    send(2, 'run.context.compacted');
    const original = task.compaction;
    send(3, 'run.context.compacting');
    send(4, 'run.context.skipped');
    send(2, 'run.context.compacted');
    assert.equal(task.compaction, original);
    assert.equal(activity.entries.length, 1);
    assert.equal(activity.entries[0].at, original?.at);
    assert.equal(activity.entries[0].kind, 'compaction');
    finishActivity(activity, 'completed');
    const end = activity.finishedAt;
    assert.ok(end);
    finishActivity(activity, 'failed');
    assert.equal(activity.status, 'completed');
    assert.equal(activity.finishedAt, end);
    assert.equal(addActivity(activity, 'tool', 'late'), false);
  });

  it('bounds diagnostics independently of chat history', () => {
    const { activity, task } = fixture();
    for (let i = 0; i < 130; i++) addActivity(activity, 'tool', 'Checking');
    assert.equal(activity.omitted, 10);
    addActivity(activity, 'progress', 'a'.repeat(3100));
    assert.equal(activity.entries.at(-1)?.text.length, 3000);
    assert.equal(task.history[0].prompt, 'Check');
  });
});
