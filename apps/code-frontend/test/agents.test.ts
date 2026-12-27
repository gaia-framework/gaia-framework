import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentActivity } from '@gaia-framework/code-preview-client';
import { active, agentCounts, agentPreview, editOutcome } from '../src/agents/presentation.ts';

function worker(status: AgentActivity['status']): AgentActivity {
  return {
    id: status,
    name: 'Calendar',
    task: 'Check time zones.',
    model: 'test',
    updatedAt: '2026-01-01T00:00:00Z',
    status,
  };
}

test('the conversation and roster agree on every state in a partially completed team', () => {
  const agents = [
    worker('completed'),
    worker('queued'),
    worker('running'),
    worker('failed'),
    worker('stopped'),
  ];

  assert.deepEqual(agents.filter(active).map(agent => agent.id), ['queued', 'running']);
  assert.equal(agentCounts(agents), '2 active · 1 completed · 1 failed · 1 stopped');
  assert.equal(agentCounts([worker('completed')]), '1 completed');
});

test('a worker card previews the first meaningful line without altering the conversation', () => {
  const task = 'Check dates.\nAcceptance criteria follow.';
  const summary = '\n- Updated **dates**.\r\n- Revision: abc123';

  assert.equal(agentPreview({ task, summary }), 'Updated **dates**.');
  assert.equal(agentPreview({ task, summary: '  ' }), 'Check dates.');
  assert.equal(agentPreview({ task, summary: '## All clear' }), 'All clear');
  assert.equal(agentPreview({ task, summary: '-5 hours' }), '-5 hours');
});

test('edit outcomes distinguish conflicts, pending and mixed results from worker completion', () => {
  const change = { path: 'dates.md', additions: 2, deletions: 1 };
  const applied = { ...change, path: 'notes.md', state: 'applied' as const };

  assert.equal(editOutcome({}), undefined);
  assert.equal(editOutcome({ integration: 'applied' }), 'Applied');
  assert.equal(editOutcome({ changes: [applied, { ...change, state: 'discarded' }] }), 'Partially applied');
  assert.equal(editOutcome({ changes: [applied, { ...change, state: 'pending' }] }), 'Awaiting review');
  assert.equal(editOutcome({ changes: [applied, { ...change, state: 'conflict' }] }), 'Conflict');
});
