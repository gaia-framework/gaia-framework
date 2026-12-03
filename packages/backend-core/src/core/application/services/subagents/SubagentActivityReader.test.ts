import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { SubagentActivityReader } from './SubagentActivityReader.js';
import type { Subagent } from '../../../domain/models/subagents/Subagent.js';
import type { Message } from '../../../domain/models/messages/Message.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import type { SubagentRepository } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { MessageRepository } from '../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunRecoveryProjectionRepository } from '../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';

describe('SubagentActivityReader', () => {
  const now = new Date('2026-10-20T12:00:00Z');
  const worker: Subagent = {
    id: 'worker',
    name: 'Authentication reviewer',
    userId: 'owner',
    parentRunId: 'parent',
    rootRunId: 'parent',
    conversationId: 'child-conversation',
    currentRunId: 'child',
    latestRunId: 'child',
    configuration: { model: 'model', tools: [], instructions: 'private instructions' },
    lifecycle: 'open',
    revision: 1,
    createdAt: now,
    updatedAt: now
  };
  const run: Run = {
    id: 'child',
    subagentId: 'worker',
    userId: 'owner',
    conversationId: worker.conversationId,
    triggerMessageId: 'trigger',
    engineType: 'native',
    status: 'running',
    statusDetail: 'waiting_for_approval',
    createdAt: now,
    updatedAt: now
  };
  function message(sequence: number, role: Message['role'], text: string): Message {
    return {
      id: `message-${sequence}`,
      sequence,
      role,
      content: [{ type: 'text', text }],
      timestamp: now,
      conversationId: worker.conversationId
    };
  }
  function fixture(canonical = worker) {
    const workers = {
      get: sinon.stub().resolves(canonical),
      listAdmissions: sinon.stub().resolves([]),
      listAdmissionPage: sinon.stub().callsFake(async () => ({ items: (await workers.listAdmissions()).filter((item: { state: string }) => item.state !== 'settled').slice(0, 1) }))
    };
    const runs = { getById: sinon.stub().resolves(run) };
    const messages = { getMessages: sinon.stub().resolves([]) };
    const projections = { getByRunId: sinon.stub().resolves(null) };
    const reader = new SubagentActivityReader(workers as unknown as SubagentRepository, runs as unknown as RunRepository,
      messages as unknown as MessageRepository, projections as unknown as RunRecoveryProjectionRepository);

    return { reader, workers, runs, messages, projections };
  }

  it('exposes live visible progress before approval and canonical cancellation afterward without reasoning or raw tool payloads', async () => {
    const f = fixture();

    f.messages.getMessages.resolves([message(1, 'assistant', 'Earlier visible update')]);
    f.projections.getByRunId.resolves({
      conversationId: worker.conversationId,
      updatedAt: now,
      partialContentItems: [
        { type: 'reasoning_text', text: 'SECRET reasoning' }, { type: 'intermediate_text', text: 'Checking the latest task' },
        {
          type: 'tool_invocation',
          toolInvocationId: 'call',
          toolId: 'calculator',
          functionName: 'calculator',
          status: 'requires_approval',
          displayArguments: { value: 'SECRET args' },
          displayResult: { value: 'SECRET result' }
        },
      ]
    });
    const before = await f.reader.read(worker);

    assert.equal(before.liveRun?.statusDetail, 'waiting_for_approval');
    assert.equal(before.latestUpdate?.text, 'Checking the latest task');
    assert.equal(before.liveRun?.content[1].status, 'requires_approval');
    assert.doesNotMatch(JSON.stringify(before), /SECRET|private instructions|reasoning_text/);
    f.runs.getById.resolves({ ...run, status: 'cancelled', statusDetail: undefined });
    const after = await f.reader.read(worker);

    assert.equal(after.liveRun?.status, 'cancelled');
    assert.equal(after.messages[0].content[0].text, 'Earlier visible update');
  });

  it('bounds text, page size and content items and returns a cursor with canonical references', async () => {
    const f = fixture();
    const page = Array.from({ length: 33 }, (_, i) => ({
      ...message(i + 1, 'assistant', 'x'.repeat(100_000)),
      content: Array.from({ length: 12 }, () => ({ type: 'text' as const, text: 'x'.repeat(100_000) }))
    }));

    f.messages.getMessages.onFirstCall().resolves(page);
    f.messages.getMessages.onSecondCall().resolves([page[32]]);
    const result = await f.reader.read(worker, { limit: 1000, beforeSequence: 90 });

    assert.equal(result.messages.length, 32);
    assert.equal(result.nextCursor, 2);
    assert.equal(result.truncated, true);
    assert.ok(result.messages.every(item => item.content.length <= 4));
    assert.ok(JSON.stringify(result).length < 30_000);
    assert.equal(result.conversationRef, '/conversations/child-conversation/messages');
    assert.equal(result.runHistoryRef, '/subagents/worker/runs');
    sinon.assert.calledWithExactly(f.messages.getMessages, worker.conversationId,
      { limit: 33, beforeSequence: 90, includeIntermediate: true });
  });

  it('previews the latest visible block from its beginning while preserving inspection tail bounds', async () => {
    const f = fixture();
    const longProgress = `I will outline the current progress.\n\n${'Visible progress details. '.repeat(250)}Progress tail.`;
    const longFinal = `The final result begins here.\n\n${'Final result details. '.repeat(250)}Final tail.`;
    const canonical = {
      ...message(1, 'assistant', ''),
      content: [
        { type: 'intermediate_text' as const, text: longProgress },
        { type: 'text' as const, text: longFinal },
        { type: 'reasoning_text' as const, text: 'SECRET reasoning after visible text' },
      ]
    };

    f.messages.getMessages.resolves([canonical]);
    f.projections.getByRunId.resolves({
      conversationId: worker.conversationId,
      updatedAt: now,
      partialContentItems: [
        { type: 'intermediate_text', text: 'Earlier progress that must not be joined' },
        { type: 'intermediate_text', text: longProgress },
        { type: 'reasoning_text', text: 'SECRET live reasoning' },
      ]
    });

    const active = await f.reader.read(worker);

    assert.equal(active.latestUpdate?.text, `${longProgress.replace(/\s+/g, ' ').slice(0, 237)}...`);
    assert.equal(active.latestUpdate.text.length, 240);
    assert(!active.latestUpdate.text.includes('Progress tail'));
    assert.equal(active.liveRun?.content[1].text, longProgress.slice(-4096));
    assert.equal(active.truncated, true);

    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      f.runs.getById.resolves({ ...run, status, statusDetail: undefined });
      const settled = await f.reader.read(worker);

      assert.equal(settled.latestUpdate?.text, `${longFinal.replace(/\s+/g, ' ').slice(0, 237)}...`);
      assert(!settled.latestUpdate.text.includes('Visible progress'));
      assert.doesNotMatch(settled.latestUpdate.text, /SECRET|Final tail|Progress tail/);
    }
  });

  it('falls back to a visible tool status without exposing reasoning or tool payloads', async () => {
    const f = fixture();

    f.projections.getByRunId.resolves({
      conversationId: worker.conversationId,
      updatedAt: now,
      partialContentItems: [
        { type: 'intermediate_text', text: ' \n\t ' },
        { type: 'reasoning_text', text: 'SECRET reasoning' },
        {
          type: 'tool_invocation',
          functionName: 'calculator',
          toolInvocationId: 'call',
          status: 'running',
          displayResult: { value: 'SECRET result' }
        },
      ]
    });
    const result = await f.reader.read(worker);

    assert.equal(result.latestUpdate?.text, 'calculator: running');
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  });

  it('uses the earliest pending turn when no worker lease is held and prefers assistant activity over a newer user follow-up', async () => {
    const f = fixture({ ...worker, currentRunId: undefined, latestRunId: 'last-queued' });

    f.workers.listAdmissions.resolves([{ runId: 'settled', state: 'settled' }, { runId: 'first-queued', state: 'pending' }, { runId: 'last-queued', state: 'pending' }]);
    f.runs.getById.resolves({ ...run, id: 'first-queued', status: 'queued' });
    f.messages.getMessages.onFirstCall().resolves([message(1, 'assistant', 'Last worker update'), message(2, 'user', 'New follow-up')]);
    f.messages.getMessages.onSecondCall().resolves([message(1, 'assistant', 'Last worker update')]);
    const result = await f.reader.read(worker, { limit: 1 });

    sinon.assert.calledWithExactly(f.runs.getById, 'first-queued');
    assert.equal(result.latestUpdate?.text, 'Last worker update');
    assert.equal(result.messages[0].role, 'user');
  });

  it('rejects a mismatched canonical worker, child owner or projection Conversation', async () => {
    const f = fixture();

    f.workers.get.resolves({ ...worker, conversationId: 'another' });
    await assert.rejects(f.reader.read(worker), { code: 'subagent_not_found' });
    sinon.assert.notCalled(f.messages.getMessages);
    f.workers.get.resolves(worker);
    f.runs.getById.resolves({ ...run, userId: 'another-owner' });
    await assert.rejects(f.reader.read(worker), { code: 'subagent_not_found' });
    f.runs.getById.resolves(run);
    f.projections.getByRunId.resolves({ conversationId: 'another', partialContentItems: [] });
    await assert.rejects(f.reader.read(worker), { code: 'subagent_not_found' });
  });
});
