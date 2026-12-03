import assert from 'node:assert/strict';
import { appendRejectedFinalCandidateCorrection, retireRejectedFinalCandidatePair } from './RejectedFinalCandidateHistory.js';
import { DurableRunExecutionSessionFactory } from '../../../../application/services/runs/DurableRunExecutionSessionFactory.js';
import { AesGcmRunApprovalContinuationProtector } from '../../../services/runs/approval/AesGcmRunApprovalContinuationProtector.js';
import type { RunContinuationState } from '../../../../domain/models/runs/RunContinuationState.js';

const user = { role: 'user', text: 'Actual task' };
const first = { role: 'assistant', text: 'Rejected first draft', signature: 'signed-first' };
const feedback = { role: 'user', text: 'Server correction' };
const next = { role: 'assistant', text: 'Rejected second draft', signature: 'signed-second' };

describe('Rejected final-candidate tail history', () => {
  it('retires only the exact prior pair while retaining an admitted whole signed, media and tool message', () => {
    const prior = appendRejectedFinalCandidateCorrection<Record<string, unknown>>([user, first], feedback, undefined, true);
    const tool = { role: 'assistant', content: [
        { type: 'thinking', thinking: 'New tool step', signature: 'new-signed-block' },
        { type: 'image', data: 'actual-media' }, { type: 'tool_use', id: 'actual-call', name: 'read', input: {} },
      ] };
    const history = [...prior.history, tool];
    const retired = retireRejectedFinalCandidatePair(history, prior.pair);

    assert.deepEqual(retired, [user, tool]);
    assert.equal(retired[1], tool);
    assert.deepEqual(history, [user, first, feedback, tool]);

    const restored = structuredClone(history);

    assert.deepEqual(retireRejectedFinalCandidatePair(restored, prior.pair), restored);
    assert.deepEqual(retireRejectedFinalCandidatePair(history, undefined), history);
  });

  it('persists the bounded working snapshot, while restored input never matches an old ephemeral pair', async () => {
    let state: RunContinuationState | null = null;
    const factory = new DurableRunExecutionSessionFactory({
      get: async () => state && structuredClone(state),
      save: async value => {
        state = structuredClone({ ...value, revision: value.revision + 1 });

        return state;
      },
    }, { getActiveCheckpointForRun: async () => null } as never,
      new AesGcmRunApprovalContinuationProtector({ getOptionalString: () => 'ab'.repeat(32) } as never), {
        storeStructuredMedia: async (value: unknown) => structuredClone(value),
        resolveStructuredMedia: async (value: unknown) => structuredClone(value),
      } as never);
    const input = { authority: { runId: 'run', ownerId: 'owner' }, userId: 'user',
      settings: { durable: true, maxToolCallRounds: 5, context: { mode: 'disabled' as const } }, signal: new AbortController().signal };
    const binding = { provider: 'anthropic_messages' as const, model: 'fixture', codecVersion: 1 };
    const session = await factory.create(input);
    const prefix: Record<string, unknown>[] = [user,
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'Actual tool step', signature: 'tool-signature' },
        { type: 'tool_use', id: 'actual-call', name: 'read', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'actual-call', content: 'Actual returned evidence' }] }];
    const prior = appendRejectedFinalCandidateCorrection([...prefix, first], feedback, undefined, true);

    session.toolRoundBudget.consume();

    const prepared = await session.prepareRequest(binding, prior.history);
    const latest = appendRejectedFinalCandidateCorrection([...prepared, next], feedback, prior.pair, true);

    session.toolRoundBudget.consume();
    await session.prepareRequest(binding, latest.history);

    assert.deepEqual(session.getPreparedInput(), [...prefix, next, feedback]);
    assert.equal(session.getPreparedInput()[3], next, 'Current signed object stays intact before protection');
    assert.equal(session.toolRoundBudget.consumed, 2);

    const restored = await factory.create(input);
    const recovered = await restored.prepareRequest<Record<string, unknown>>(binding, [{ ignored: 'Never resurrect original input' }]);

    assert.deepEqual(recovered, [...prefix, next, feedback]);
    assert.equal(restored.toolRoundBudget.consumed, 2);
    assert(!JSON.stringify(recovered).includes(first.text), 'Working snapshots are not an append-only rejected-response journal');

    const fresh = { role: 'assistant', text: 'A later rejected draft', signature: 'fresh-signature' };
    const afterRestore = appendRejectedFinalCandidateCorrection([...recovered, fresh], feedback, latest.pair, true);

    assert.deepEqual(afterRestore.history, [...recovered, fresh, feedback], 'Restored object identities invalidate earlier ephemeral markers');
  });

  it('retires only the exact unchanged prior pair and retains every other message and signed object', () => {
    const initial = [user, first];
    const prior = appendRejectedFinalCandidateCorrection(initial, feedback, undefined, true);
    const history = [...prior.history, next];
    const result = appendRejectedFinalCandidateCorrection(history, feedback, prior.pair, true);

    assert.deepEqual(result.history, [user, next, feedback]);
    assert.equal(result.history[0], user);
    assert.equal(result.history[1], next);
    assert.deepEqual(initial, [user, first]);
    assert.deepEqual(history, [user, first, feedback, next]);
  });

  it('does not match cloned, interposed, in-place changed or cyclic prepared history', () => {
    const candidate = { ...first };
    const correction = { ...feedback };
    const prior = appendRejectedFinalCandidateCorrection([user, candidate], correction, undefined, true);
    const cloned = [...structuredClone(prior.history), next];
    const interposed = [...prior.history, { role: 'user', text: 'Actual new input' }, next];

    for (const history of [cloned, interposed]) {
      assert.deepEqual(appendRejectedFinalCandidateCorrection(history, feedback, prior.pair, true).history, [...history, feedback]);
    }

    candidate.text = 'Changed by preparation';

    const changed = [...prior.history, next];

    assert.deepEqual(appendRejectedFinalCandidateCorrection(changed, feedback, prior.pair, true).history, [...changed, feedback]);

    const circular: Record<string, unknown> = {};

    circular.self = circular;
    Object.assign(candidate, { circular });

    assert.deepEqual(appendRejectedFinalCandidateCorrection(changed, feedback, prior.pair, true).history, [...changed, feedback]);
  });

  it('never retires an ineligible or reset pair, and does not retain a marker for an unrepresentable candidate', () => {
    const prior = appendRejectedFinalCandidateCorrection([user, first], feedback, undefined, true);
    const history = [...prior.history, next];
    const ineligible = appendRejectedFinalCandidateCorrection(history, feedback, prior.pair, false);

    assert.deepEqual(ineligible.history, [...history, feedback]);
    assert.equal(ineligible.pair, undefined);
    assert.deepEqual(appendRejectedFinalCandidateCorrection(history, feedback, undefined, true).history, [...history, feedback]);

    const circular: Record<string, unknown> = {};

    circular.self = circular;

    const result = appendRejectedFinalCandidateCorrection([circular], {}, undefined, true);

    assert.equal(result.pair, undefined);
    assert.equal(result.history[0], circular);
  });
});
