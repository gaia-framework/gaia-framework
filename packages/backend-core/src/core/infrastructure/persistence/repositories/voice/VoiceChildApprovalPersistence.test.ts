import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { KnexVoiceSessionRepository } from './KnexVoiceSessionRepository.js';
import type { VoiceChildApprovalOffer, VoiceDelegationRecord, VoiceIdentity } from '../../../../domain/models/voice/VoiceSession.js';

describe('Child voice approval durable offer and decision claims (SQLite)', () => {
  let db: Knex;
  let repository: KnexVoiceSessionRepository;
  const identity: VoiceIdentity = {
    sessionId: 'session',
    userId: 'owner',
    conversationId: 'conversation',
    epoch: 1,
    generation: 1,
    supportsSubagents: true
  };
  const parent: VoiceDelegationRecord = {
    ...identity,
    id: 'parent',
    taskId: 'task',
    taskRevision: 1,
    revision: 0,
    providerDelegationId: 'provider',
    runId: 'parent-run',
    status: 'dispatched',
    runAdmitted: true,
    contextRevision: 5,
    offsetMs: 0,
    resultDelivered: false
  };
  const calls = [{ providerCallId: 'call', toolName: 'calculator', toolArgumentsHash: 'hash' }];

  async function put(record: VoiceDelegationRecord) {
    await db('voice_delegations').insert({
      id: record.id,
      sessionId: identity.sessionId,
      runId: record.runId,
      status: record.status,
      revision: record.revision ?? 0,
      delegation: JSON.stringify(record)
    });
  }
  async function stored(id = parent.id): Promise<VoiceDelegationRecord> {
    return JSON.parse((await db('voice_delegations').where({ id }).first()).delegation);
  }
  async function offer(index = 1): Promise<VoiceChildApprovalOffer> {
    const runId = `child-${index}`, subagentId = `worker-${index}`, requestId = `request-${index}`;

    await db('runs').insert({
      id: runId,
      userId: 'owner',
      conversationId: `child-conversation-${index}`,
      parentRunId: parent.runId,
      rootRunId: parent.runId,
      subagentId,
      status: 'running'
    });
    await db('subagents').insert({
      id: subagentId,
      userId: 'owner',
      conversationId: `child-conversation-${index}`,
      lifecycle: 'open',
      currentRunId: runId
    });
    await db('subagent_admissions').insert({
      runId,
      userId: 'owner',
      parentRunId: parent.runId,
      rootRunId: parent.runId,
      subagentId,
      sequence: index,
      state: 'running'
    });
    await db('run_approval_requests').insert({
      id: requestId,
      runId,
      userId: 'owner',
      checkpointId: `checkpoint-${index}`,
      status: 'pending',
      gatedToolCalls: JSON.stringify(calls)
    });

    return {
      target: {
        runId,
        parentRunId: parent.runId,
        rootRunId: parent.runId,
        subagentId,
        conversationId: `child-conversation-${index}`,
        admissionSequence: index
      },
      requestId,
      checkpointId: `checkpoint-${index}`,
      toolCalls: calls,
      fingerprint: `fingerprint-${index}`,
      epoch: 1,
      generation: 1,
      contextRevision: 5,
      commandId: `approval-child:${index}`,
      accepted: false,
      voiceEligible: true
    };
  }
  async function review(offer: VoiceChildApprovalOffer): Promise<VoiceDelegationRecord> {
    const record: VoiceDelegationRecord = {
      ...parent,
      id: 'review',
      runId: 'reserved-review-run',
      status: 'claimed',
      runAdmitted: false,
      resolvedInput: { messageId: 'message', contextRevision: 6 }
    };

    await put(record);
    record.status = 'completed';
    record.resultDelivered = true;
    record.approvalDecision = {
      requestId: offer.requestId,
      runId: offer.target.runId,
      fingerprint: offer.fingerprint,
      messageId: 'message',
      contextRevision: 6,
      epoch: 1,
      action: 'approve',
      state: 'sent',
      childTarget: offer.target,
      parentTask: { taskId: 'task', taskRevision: 1 }
    };
    await db('voice_sessions').update({ state: JSON.stringify({ ...identity, contextRevision: 6 }) });

    return record;
  }

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('voice_sessions', table => {
      table.string('sessionId').primary();
      table.string('userId');
      table.integer('epoch');
      table.integer('generation');
      table.string('status');
      table.text('state');
    });
    await db.schema.createTable('voice_delegations', table => {
      table.string('id').primary();
      table.string('sessionId');
      table.string('runId');
      table.string('status');
      table.integer('revision');
      table.text('delegation');
      table.string('requestState');
      table.boolean('requestReviewPending');
    });
    await db.schema.createTable('voice_task_controls', table => {
      table.string('sessionId');
      table.string('userId');
      table.string('taskId');
      table.integer('revision');
      table.text('state');
    });
    await db.schema.createTable('voice_task_dispatches', table => {
      table.string('delegationId').primary();
      table.string('state');
      table.string('leaseToken');
      table.bigInteger('leaseExpiresAt');
    });
    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('conversationId');
      table.string('parentRunId');
      table.string('rootRunId');
      table.string('subagentId');
      table.string('status');
      table.string('cancelRequestedAt');
    });
    await db.schema.createTable('subagents', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('conversationId');
      table.string('currentRunId');
      table.string('lifecycle');
    });
    await db.schema.createTable('subagent_admissions', table => {
      table.string('runId').primary();
      table.string('userId');
      table.string('parentRunId');
      table.string('rootRunId');
      table.string('subagentId');
      table.integer('sequence');
      table.string('state');
    });
    await db.schema.createTable('run_approval_requests', table => {
      table.string('id').primary();
      table.string('runId');
      table.string('userId');
      table.string('checkpointId');
      table.string('status');
      table.text('gatedToolCalls');
    });
    await db('voice_sessions').insert({
      ...Object.fromEntries(Object.entries(identity).filter(([key]) => ['sessionId', 'userId', 'epoch', 'generation'].includes(key))),
      status: 'active',
      state: JSON.stringify({ ...identity, contextRevision: 5 })
    });
    await db('runs').insert({ id: parent.runId, userId: 'owner', conversationId: 'conversation', status: 'running' });
    await db('voice_task_controls').insert({
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task',
      revision: 0,
      state: JSON.stringify({
        sessionId: 'session',
        userId: 'owner',
        taskId: 'task',
        taskRevision: 1,
        revision: 0,
        runId: parent.runId,
        state: 'active'
      })
    });
    await put(parent);
    repository = new KnexVoiceSessionRepository(db, {
      addReferences: sinon.stub(),
      replaceReferences: sinon.stub(),
      deleteReferences: sinon.stub(),
      deleteReferencesForOwners: sinon.stub()
    });
  });
  afterEach(async () => db.destroy());

  it('ACKs only the exact child command and preserves sibling and own offers across stale semantic writes', async () => {
    const own = { requestId: 'own', accepted: false };

    await db('voice_delegations').where({ id: parent.id }).update({ delegation: JSON.stringify({ ...parent, approvalOffer: own }) });
    const first = await offer(), second = await offer(2);

    assert.equal(await repository.claimChildApprovalOffer(identity, parent, first), true);
    assert.equal(await repository.claimChildApprovalOffer(identity, parent, second), true);
    const stale = await stored();

    await repository.acknowledgeDelegation(identity, first.commandId);
    await repository.updateDelegation(identity, stale);
    const saved = await stored();

    assert.equal(saved.childApprovalOffers![first.requestId].accepted, true);
    assert.equal(saved.childApprovalOffers![second.requestId].accepted, false);
    assert.deepEqual(saved.approvalOffer, own);
  });

  it('does not revive pruned offer keys from an older captured semantic record', async () => {
    const first = await offer(), second = await offer(2);

    await repository.claimChildApprovalOffer(identity, parent, first);
    const stale = await stored();

    await db('run_approval_requests').where({ id: first.requestId }).update({ status: 'approved' });
    await repository.claimChildApprovalOffer(identity, parent, second);
    await repository.updateDelegation(identity, stale);
    assert.deepEqual(Object.keys((await stored()).childApprovalOffers!), [second.requestId]);
  });

  it('retains a decided offer through the sent decision predispatch window, then safely prunes settled metadata', async () => {
    const first = await offer(), second = await offer(2), third = await offer(3);

    await repository.claimChildApprovalOffer(identity, parent, first);
    await repository.acknowledgeDelegation(identity, first.commandId);
    const accepted = (await stored()).childApprovalOffers![first.requestId];
    const decision = await review(accepted);

    assert.equal(await repository.claimChildApprovalDecision(identity, parent, decision, accepted), true);
    await db('run_approval_requests').where({ id: first.requestId }).update({ status: 'approved' });
    second.contextRevision = 6;
    await repository.claimChildApprovalOffer(identity, parent, second);
    assert.deepEqual((await stored()).childApprovalOffers![first.requestId], accepted);
    decision.approvalDecision!.state = 'confirmed';
    await repository.updateDelegation(identity, decision);
    third.contextRevision = 6;
    await repository.claimChildApprovalOffer(identity, parent, third);
    assert.equal((await stored()).childApprovalOffers![first.requestId], undefined);
    assert.equal((await stored('review')).approvalDecision!.state, 'confirmed');
  });

  for (const change of ['hold', 'task-revision', 'cancel', 'worker', 'admission', 'hash', 'owner', 'unacknowledged'] as const)
    it(`declines an atomic decision claim after ${change} changes`, async () => {
      const candidate = await offer();

      await repository.claimChildApprovalOffer(identity, parent, candidate);

      if (change !== 'unacknowledged') await repository.acknowledgeDelegation(identity, candidate.commandId);

      const captured = (await stored()).childApprovalOffers![candidate.requestId], decision = await review(captured);

      if (change === 'hold') await repository.setTaskHold(identity, 'task', 1, { id: 'hold', evidenceId: 'evidence', question: 'Which?' });

      if (change === 'task-revision') {
        const row = await db('voice_task_controls').first(), control = JSON.parse(row.state);

        await db('voice_task_controls').update({ state: JSON.stringify({ ...control, taskRevision: 2 }) });
      }

      if (change === 'cancel') await db('runs').where({ id: parent.runId }).update({ cancelRequestedAt: 'now' });

      if (change === 'worker') await db('subagents').update({ currentRunId: 'new-assignment' });

      if (change === 'admission') await db('subagent_admissions').update({ sequence: 2 });

      if (change === 'hash') await db('run_approval_requests').update({ gatedToolCalls: JSON.stringify([{ ...calls[0], toolArgumentsHash: '' }]) });

      if (change === 'owner') await db('runs').where({ id: candidate.target.runId }).update({ userId: 'foreign' });

      assert.equal(await repository.claimChildApprovalDecision(identity, parent, decision, captured), false);
      assert.equal((await stored('review')).approvalDecision, undefined);
    });

  it('claims the exact decision only once and fences a reconnect until a new offer is ACKed', async () => {
    const candidate = await offer();

    await repository.claimChildApprovalOffer(identity, parent, candidate);
    await repository.acknowledgeDelegation(identity, candidate.commandId);
    const captured = (await stored()).childApprovalOffers![candidate.requestId], decision = await review(captured);

    assert.equal(await repository.claimChildApprovalDecision(identity, parent, decision, captured), true);
    assert.equal(await repository.claimChildApprovalDecision(identity, parent, decision, captured), false);
    await db('voice_sessions').update({
      epoch: 2,
      generation: 2,
      state: JSON.stringify({ ...identity, epoch: 2, generation: 2, contextRevision: 6 })
    });
    const current = { ...identity, epoch: 2, generation: 2 }, next = { ...candidate, epoch: 2, generation: 2, contextRevision: 6, commandId: 'new-command' };

    assert.equal(await repository.claimChildApprovalOffer(current, parent, next), true);
    await repository.acknowledgeDelegation(current, candidate.commandId);
    assert.equal((await stored()).childApprovalOffers![candidate.requestId].accepted, false);
  });

  it('bounds pending readback metadata without evicting any live request', async () => {
    for (let index = 1; index <= 32; index++)
      assert.equal(await repository.claimChildApprovalOffer(identity, parent, await offer(index)), true);

    const before = (await stored()).childApprovalOffers;

    assert.equal(await repository.claimChildApprovalOffer(identity, parent, await offer(33)), false);
    assert.deepEqual((await stored()).childApprovalOffers, before);
  });
});
