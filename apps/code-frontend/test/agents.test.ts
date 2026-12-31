import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentActivity } from '@gaia-framework/code-preview-client';
import { active, agentCounts, agentPreview, editOutcome } from '../src/agents/presentation.ts';
import {
  latestActivity,
  selectTurnModel,
  sessionPermissions,
  taskSelection,
  taskState,
  workspaceChoice,
} from '../src/state/workbenchChoices.ts';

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

test('only a new delegated task with an eligible target may enable workspace edits', () => {
  const caps = { agentEdits: true, sharedAgentEdits: true };
  const local = { local: true };
  const managed = { local: false };

  assert.equal(workspaceChoice('', caps, managed, 'team', undefined).agentWorkspace, 'shared');
  assert.equal(workspaceChoice('', caps, managed, 'standard', 'isolated').agentWorkspace, 'isolated');
  assert.equal(workspaceChoice('', caps, managed, 'team', 'advice').agentEdits, undefined);
  assert.equal(workspaceChoice('', caps, managed, undefined, 'shared').agentEdits, undefined);
  assert.equal(workspaceChoice('active', caps, managed, 'team', 'isolated').agentEdits, undefined);
  assert.equal(workspaceChoice('', caps, local, 'standard', 'isolated').agentEdits, undefined);
  assert.equal(workspaceChoice('', { ...caps, localAgentEdits: true }, local, 'team', 'shared').agentWorkspace, 'shared');
});

test('old grants cannot turn on tools or debugging after reconnecting to a restricted host', () => {
  const selected = { permissions: { debug: true, autoApprove: true } };
  const target = { agentDebug: true, autoApproveTools: ['code_workspace'] };
  const caps = { sessionPermissions: true };
  const restricted = { debugging: 'off', autoApprove: false };

  assert.deepEqual(sessionPermissions('a', caps, selected, target, undefined).permissions,
    { debugging: 'session', autoApprove: true });
  assert.deepEqual(sessionPermissions('a', caps, selected, {}, undefined).permissions, restricted);
  assert.deepEqual(sessionPermissions('a', caps, undefined, target, undefined).permissions, restricted);
  assert.deepEqual(sessionPermissions('a', caps, { ...selected, routine: {} }, target, undefined).permissions, restricted);
});

test('opening a task ignores the previous session while keeping the same list scope', () => {
  const previous = { id: 'a' };
  const caps = { draftScope: 'paired' };
  assert.deepEqual(taskSelection('b', previous, caps), {
    selected: undefined,
    openingTask: true,
    listScope: 'paired',
  });
  assert.equal(taskSelection('a', previous, caps).selected, previous);
  assert.equal(taskSelection('', previous, caps).openingTask, false);
  assert.equal(taskSelection('b', previous, null).openingTask, false);
  assert.equal(taskSelection('b', previous, undefined).listScope, undefined);
  assert.equal(taskSelection('b', previous, {}).listScope, '');
});

test('a model switch hides stale context and never leaks a selection to another session', () => {
  const context = { used: 80, limit: 100 };
  const session = { model: 'original', history: [{ activity: { context } }] };
  const caps = { turnModels: true, models: ['original', 'new'] };
  const choice = { id: 'a', model: 'new' };

  const changed = selectTurnModel('a', session, caps, choice, 'original');
  assert.equal(changed.currentModel, 'new');
  assert.equal(latestActivity(session, changed.currentModel).context, undefined);
  const next = selectTurnModel('b', session, caps, choice, 'new');
  assert.equal(next.override, undefined);
  assert.equal(latestActivity(session, next.currentModel).context, context);
});

test('steering requires the active attempt and never bypasses an approval or loses media', () => {
  const session = { state: 'running', steerable: true, attempt: 'v1' };
  const caps = { steering: true };

  assert.equal(taskState(session, caps, false, 0).canSteer, true);
  assert.equal(taskState(session, caps, false, 1).canSteer, false);
  assert.equal(taskState({ ...session, approval: {} }, caps, false, 0).canSteer, false);
  assert.equal(taskState({ ...session, state: 'stopping' }, caps, false, 0).canSteer, false);
  assert.equal(taskState({ ...session, attempt: undefined }, caps, false, 0).canSteer, false);
});
