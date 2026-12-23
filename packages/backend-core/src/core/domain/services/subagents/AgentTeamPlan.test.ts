import assert from 'node:assert/strict';
import { planTeam, decide, recordAttempt, selectAssignment } from './AgentTeamPlan.js';
import { exchangeNotes } from './AgentTeamNotes.js';

const limits = { maxTasks: 4, maxDependencies: 6, maxAttempts: 2, messaging: true, maxNotes: 5 };
const assignment = { expectedTaskRevision: 2, expectedBindingRevision: 1, inputs: [] };

function plan() {
  const spec = { instructions: 'Check', acceptance: 'Prove it', allowMessages: true };
  return planTeam('parent', {
    kind: 'plan', objective: 'Research', limits,
    roles: [{ key: 'R', name: 'Research' }, { key: 'T', name: 'Test' }],
    tasks: [
      { ...spec, key: 'A', role: 'R', dependsOn: [] },
      { ...spec, key: 'B', role: 'T', dependsOn: [] },
      { ...spec, key: 'C', role: 'T', dependsOn: ['A', 'B'] },
    ],
  });
}

describe('Agent Team coordination', () => {
  it('rejects a cyclic graph without changing the original plan', () => {
    const board = plan();
    const { instructions, acceptance } = board.tasks[0];
    assert.throws(() => planTeam('parent', {
      kind: 'edit', expectedRevision: board.revision, tasks: [{ key: 'A', instructions, acceptance, role: 'R', dependsOn: ['C'] }],
    }, board), /Circular dependency/);
    assert.deepEqual(board.tasks[0].dependsOn, []);
  });

  it('requires evidence acceptance before handoff and exposes skipped work', () => {
    const board = plan();
    assert.throws(() => selectAssignment(board, 'C', { ...assignment, expectedTaskRevision: 1 }), { code: 'team_dependencies_pending' });
    recordAttempt(board, 'A', assignment, 'researcher', 'child1');
    assert.throws(() => decide(board, 'A', { expectedTaskRevision: 3, decision: 'accept', reason: 'OK' }));
    decide(board, 'B', { expectedTaskRevision: 2, decision: 'abandon', reason: 'No sample' });
    assert.equal(board.tasks[2].state, 'blocked');
  });

  it('delivers notes once to the intended active attempt and never to its successor', () => {
    const board = plan();
    const now = new Date();
    recordAttempt(board, 'A', assignment, 'researcher', 'child1');
    recordAttempt(board, 'B', assignment, 'tester', 'child2');
    const send = { kind: 'send' as const, runId: 'child1', to: 'B', text: 'Sample ready' };
    exchangeNotes(board, send, 'note', now);
    assert.throws(() => exchangeNotes(board, send, 'tooSoon', now), { code: 'team_note_limit' });
    const inbox = { kind: 'inbox' as const, runId: 'child2' };
    assert.deepEqual(exchangeNotes(board, inbox, 'read', now), { notes: [{ from: 'A', text: 'Sample ready' }] });
    assert.deepEqual(exchangeNotes(board, inbox, 'again', now), { notes: [] });
    board.tasks[1].state = 'review';
    assert.throws(() => exchangeNotes(board, inbox, 'late', now), { code: 'team_notes_disabled' });
    assert.throws(() => exchangeNotes(board, { ...inbox, runId: 'other' }, 'other', now));
  });
});
