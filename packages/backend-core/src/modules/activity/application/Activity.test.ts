import assert from 'node:assert/strict';
import type { Assignment } from '../../delegation/domain/Assignment.js';
import { Activity, sourceLimit, type Row } from './Activity.js';

const at = '2026-12-15T12:00:00.000Z';
function work(id: string, source = 'workflow'): Row {
  return {
    id: source + ':' + id,
    source,
    sourceId: id,
    section: 'now',
    title: id,
    detail: '',
    status: 'running',
    updatedAt: at,
    needsYou: false,
    revision: 1,
    actions: [],
  };
}

function plan(id: string): Assignment {
  return {
    id,
    objective: id,
    permission: 'review',
    status: 'running',
    updatedAt: at,
    createdAt: at,
    expiresAt: at,
    revision: 5,
    detail: '',
    failures: 0,
    requests: [],
    events: [],
    steps: [{ kind: 'workflow', label: 'Check', detail: '', status: 'running', executionId: 'owned' }],
  };
}

describe('Activity owner projection', () => {
  it('deduplicates active children and repeated snapshots, and counts only visible roots', async () => {
    const app = new Activity(
      {
        store: {
          async list(owner, limit) {
            assert.equal(owner, 'alice');
            assert.equal(limit, sourceLimit + 1);
            return [plan('assignment'), plan('revoked')];
          },
        },
        visible: async (_owner, assignment) => assignment.id !== 'revoked',
      },
      {
        workflow: async () => [
          work('owned'),
          { ...work('other'), revision: 2, needsYou: true },
          work('other'),
        ],
        task: async () => {
          throw new Error('sensitive payload');
        },
      },
    );
    const result = await app.page('alice', { limit: 1 });
    assert.equal(result.items[0].revision, 2);
    assert.equal(result.active, 2);
    assert.equal(result.needsYou, 1);
    assert.deepEqual(result.partial, ['task']);
    assert.ok(result.nextCursor);
    const page = await app.page('alice', { cursor: result.nextCursor });
    assert.deepEqual(
      page.items.map((i) => i.id),
      ['assignment'],
    );
    assert.ok(!JSON.stringify(page).includes('children'));
    assert.deepEqual((await app.summary('alice')).partial, ['task']);
    assert.equal((await app.summary('alice')).active, 2);
  });

  it('checks cursor and limit before querying a source and rejects malformed timestamps', async () => {
    let calls = 0;
    const app = new Activity(
      {
        store: {
          list: async () => {
            calls++;
            return [];
          },
        },
        visible: async () => true,
      },
      {},
    );
    for (const cursor of ['-', 'x'.repeat(801), Buffer.from('1|2026-nonsense|job').toString('base64url')]) {
      await assert.rejects(app.page('a', { cursor }), /Invalid activity cursor/);
    }
    await assert.rejects(app.page('a', { limit: 0 }), /Invalid activity limit/);
    assert.equal(calls, 0);
  });

  it('never confuses a draft pull request ID with a workflow or suppresses a scheduled reminder', async () => {
    const assignment = plan('finished');
    assignment.status = 'completed';
    assignment.steps = [
      { kind: 'draft-pr', label: 'Draft', detail: '', status: 'verified', executionId: 'same' },
      { kind: 'remind', label: 'Remind', detail: '', status: 'verified', executionId: 'future' },
    ];
    const app = new Activity(
      { store: { list: async () => [assignment] }, visible: async () => true },
      {
        workflow: async () => [work('same')],
        task: async () => [work('future', 'task')],
      },
    );
    assert.equal((await app.summary('a')).active, 2);
  });
});
