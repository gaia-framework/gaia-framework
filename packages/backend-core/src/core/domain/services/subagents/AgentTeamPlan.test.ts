import { publishArtifact, visibleArtifacts } from './TeamWorkspace.js';
import { matchesContract } from './TeamEvidence.js';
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
  it('checks a required structured result without type coercion or accepting invalid JSON', () => {
    const contract = { resultSchema: { type: 'object' as const, required: ['count'],
      properties: { count: { type: 'integer' as const } } } };
    assert.ok(matchesContract(contract, '{"count":3}'));
    for (const value of ['{}', '[]', '{"count":"3"}', '{"count":1.3}', 'broken', '{"count":1e400}'])
      assert.equal(matchesContract(contract, value), false);
  });

  it('lets a replacement worker revise its task artifact without exposing a prior attempt', () => {
    const board = plan();
    const now = new Date();
    recordAttempt(board, 'A', assignment, 'worker', 'previous');
    const publish = { kind: 'publish' as const, key: 'proof', title: 'Proof', text: 'Old work',
      mediaIds: [], expectedVersion: 0, runId: 'previous' };
    publishArtifact(board, publish, now);
    const task = board.tasks[0];
    task.attempts.push({ ...task.attempts[0], attempt: 2, childRunId: 'replacement' });
    const replacement = { ...publish, runId: 'replacement', text: 'New work' };
    assert.deepEqual(visibleArtifacts(board, 'replacement'), []);
    assert.throws(() => publishArtifact(board, replacement, now), /expectedVersion 1/);
    const next = publishArtifact(board, { ...replacement, expectedVersion: 1 }, now);
    assert.equal(next.version, 2);
    assert.deepEqual(visibleArtifacts(board, 'replacement'), [next]);
    recordAttempt(board, 'B', assignment, 'other', 'unrelated');
    assert.throws(() => publishArtifact(board, { ...publish, runId: 'unrelated' }, now), /another task/);
  });

  it('delivers a broadcast only to active opted-in peers with independent receipts', () => {
    const board = plan();
    board.tasks[2].state = 'ready';
    board.tasks[2].revision = 2;
    board.tasks[2].dependsOn = [];
    board.roles.push({ key: 'Other', name: 'Third', bindingRevision: 1 });
    board.tasks[2].role = 'Other';
    for (const item of board.tasks) recordAttempt(board, item.key, assignment, item.role, item.key);
    const now = new Date();
    exchangeNotes(board, { kind: 'send', noteKind: 'broadcast', runId: 'A', to: 'all', text: 'Data' }, 'first', now);
    assert.deepEqual(board.notes.map(n => n.to), ['B', 'C']);
    assert.notEqual(board.notes[0].id, board.notes[1].id);
    exchangeNotes(board, { kind: 'inbox', runId: 'B' }, 'read', now);
    exchangeNotes(board, { kind: 'ack', runId: 'B', noteId: 'first' }, 'ack', now);
    assert.ok(board.notes[0].acknowledgedAt);
    assert.equal(board.notes[1].deliveredAt, undefined);
  });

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
    const inbox = { kind: 'inbox' as const, runId: 'child2' };
    assert.deepEqual(exchangeNotes(board, inbox, 'read', now), { notes: [{ id: 'note', kind: 'info', replyTo: undefined, from: 'A', text: 'Sample ready' }] });
    assert.deepEqual(exchangeNotes(board, inbox, 'again', now), { notes: [] });
    board.tasks[1].state = 'review';
    assert.throws(() => exchangeNotes(board, inbox, 'late', now), { code: 'team_notes_disabled' });
    assert.throws(() => exchangeNotes(board, { ...inbox, runId: 'other' }, 'other', now));
  });

  it('allows rapid sends, preserves the shared limit and recovers only unacknowledged deliveries', () => {
    const board = plan();
    board.limits = { ...board.limits, maxNotes: 10 };
    const now = new Date();
    recordAttempt(board, 'A', assignment, 'researcher', 'child1');
    recordAttempt(board, 'B', assignment, 'tester', 'child2');
    const send = { kind: 'send' as const, runId: 'child1', to: 'B', text: 'a'.repeat(4000) };
    for (let i = 0; i < 10; i++) exchangeNotes(board, send, String(i), now);
    assert.throws(() => exchangeNotes(board, send, 'extra', now), { code: 'team_note_limit' });
    const inbox = { kind: 'inbox' as const, runId: 'child2' };
    const first = exchangeNotes(board, inbox, 'first', now);
    assert.ok('notes' in first);
    assert.equal(first.remaining, 7);
    assert.equal(board.notes.filter(n => n.deliveredAt).length, 3);
    exchangeNotes(board, { kind: 'ack', runId: 'child2', noteId: '1' }, 'ack', now);
    const recovered = exchangeNotes(board, { ...inbox, includeUnacknowledged: true }, 'again', now);
    assert.ok('notes' in recovered);
    assert.deepEqual(recovered.notes.map(n => n.id), ['0', '2', '3']);
    const next = exchangeNotes(board, inbox, 'next', now);
    assert.ok('notes' in next);
    assert.equal(next.remaining, 3);
  });

  it('does not re-advertise an exhausted task after editing a blocked task', () => {
    const board = plan();
    board.limits.maxAttempts = 1;
    recordAttempt(board, 'A', assignment, 'worker', 'child');
    const task = board.tasks[0];
    task.state = 'blocked';
    const updated = planTeam('parent', { kind: 'edit', expectedRevision: board.revision, tasks: [{
      key: 'A', role: 'R', dependsOn: [], instructions: 'Try again', acceptance: 'New criteria',
    }] }, board);
    assert.equal(updated.tasks[0].state, 'blocked');
    assert.equal(updated.tasks[0].attempts[0].acceptance, 'Prove it');
  });

  it('checks exclusive claims, required evidence and reviewer identity under admission', () => {
    const board = plan();
    const [a, b, c] = board.tasks;
    a.resources = b.resources = ['manifest'];
    a.requiredFindings = ['evidence'];
    recordAttempt(board, 'A', assignment, 'worker', 'child');
    assert.throws(() => selectAssignment(board, 'B', assignment), { code: 'team_resource_busy' });
    a.state = 'review';
    a.attempts[0].status = 'completed';
    const input = { expectedTaskRevision: a.revision, childRunId: 'child', attempt: 1, decision: 'accept' as const, reason: 'OK' };
    assert.throws(() => decide(board, 'A', input), { code: 'team_evidence_missing' });
    decide(board, 'A', { ...input, findings: [{ key: 'evidence', text: 'Verified' }] });
    selectAssignment(board, 'B', assignment);
    c.independentReview = true;
    c.dependsOn = ['A'];
    c.state = 'ready';
    board.roles[1].subagentId = 'worker';
    assert.throws(() => selectAssignment(board, 'C', { ...assignment, expectedTaskRevision: c.revision }), /independent worker/);
  });
});
