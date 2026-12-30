import { expect } from "chai";
import { rejects } from "node:assert/strict";
import createKnex, { type Knex } from "knex";
import sinon from "sinon";
import { up as createRunApprovalTables } from "../../db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js";
import { up as createRunContinuations } from '../../db/knex/migrations/runs/20261019001000_add_run_continuations.js';
import { up as createRunEvents } from '../../db/knex/migrations/runs/20260322164906_create_run_events_table.js';
import { up as createProjections } from '../../db/knex/migrations/runs/20260412110000_create_run_recovery_projections_table.js';
import { up as createRunSequences } from '../../db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js';
import type { MediaReferenceRecorder } from "../../repositories/media/KnexMediaReferenceRecorder.js";
import { KnexRunApprovalDao } from "./KnexRunApprovalDao.js";
import { KnexRunEventDao } from './KnexRunEventDao.js';
import type { RunApprovalCheckpoint } from '../../../../domain/models/runs/RunApproval.js';
import { encodeSubagentCompletion, SUBAGENT_COMPLETION_PROVIDER } from '../../../../domain/services/runs/SubagentJoinContinuation.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';

describe("KnexRunApprovalDao approval continuation lifecycle", () => {
  let knex: Knex;
  let dao: KnexRunApprovalDao;
  let mediaReferenceRecorder: MediaReferenceRecorder;

  beforeEach(async () => {
    knex = createKnex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });

    await knex.schema.createTable("runs", table => {
      table.uuid("id").primary();
      table.string("status").notNullable().defaultTo("running");
      table.timestamp("cancelRequestedAt").nullable();
    });
    await createRunApprovalTables(knex);
    await createRunContinuations(knex);
    await knex.schema.alterTable('run_approval_checkpoints', table => {
      table.string('kind').nullable();
      table.string('approvalRequestId').nullable().alter();
    });
    mediaReferenceRecorder = {
      addReferences: sinon.stub().resolves(),
      replaceReferences: sinon.stub().resolves(),
      deleteReferences: sinon.stub().resolves(),
      deleteReferencesForOwners: sinon.stub().resolves(),
    } satisfies MediaReferenceRecorder;
    dao = new KnexRunApprovalDao(knex, mediaReferenceRecorder);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it('keeps an externally admitted coordination claim fenced during deferred recovery', async () => {
    await knex.schema.createTable('voice_tool_operations', table => {
      table.string('id').primary(); table.string('runId'); table.string('providerCallId');
    });
    await knex('runs').insert({ id: 'parent' });
    const checkpoint: RunApprovalCheckpoint = {
      id: 'coordination-checkpoint', runId: 'parent', kind: 'subagent', approvalRequestId: null,
      provider: 'openai_responses', status: 'executing', baseSnapshotRunId: 'parent', baseMessageCount: 1,
      continuationDelta: [{ type: 'function_call', call_id: 'original-call', name: 'subagent_update', arguments: '{}' }],
      toolCalls: [{ providerCallId: 'original-call', toolName: 'subagent_update', toolArguments: {}, toolArgumentsHash: 'original-hash',
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'executing' }],
      createdAt: new Date(), updatedAt: new Date(),
    };
    await dao.createVoiceContextCheckpoint(checkpoint);
    await knex('voice_tool_operations').insert({ id: 'external-claim', runId: 'parent', providerCallId: 'original-call' });
    await rejects(dao.deferCheckpointToolCalls(checkpoint.id, ['original-call']), /admitted operation cannot be deferred/);
    expect((await dao.getCheckpointById(checkpoint.id))?.toolCalls).to.deep.equal(checkpoint.toolCalls);
    await knex('voice_tool_operations').where({ id: 'external-claim' }).del();
    await dao.deferCheckpointToolCalls(checkpoint.id, ['original-call']);
    expect((await dao.getCheckpointById(checkpoint.id))?.toolCalls).to.deep.equal([
      { ...checkpoint.toolCalls[0], executionStatus: 'pending' },
    ]);
  });

  it('recovers an initial completion join across repository replacement without approval or tool records', async () => {
    await knex('runs').insert({ id: 'external-parent' });
    const checkpoint: RunApprovalCheckpoint = {
      id: 'completion', runId: 'external-parent', kind: 'subagent_join', approvalRequestId: null,
      provider: SUBAGENT_COMPLETION_PROVIDER, status: 'context_wait', baseSnapshotRunId: 'external-parent', baseMessageCount: 1,
      continuationDelta: encodeSubagentCompletion({ role: 'assistant', content: [{ type: 'text', text: 'Proposed completion' }] }),
      toolCalls: [], createdAt: new Date(), updatedAt: new Date(),
    };
    await dao.createVoiceContextCheckpoint(checkpoint);

    const replacement = new KnexRunApprovalDao(knex, mediaReferenceRecorder);
    const restored = await replacement.getActiveCheckpointForRun('external-parent');
    expect(restored?.continuationDelta).to.deep.equal(checkpoint.continuationDelta);
    expect(restored?.approvalRequestId).to.be.null;
    expect(restored?.toolCalls).to.deep.equal([]);
    expect(await knex('run_approval_requests')).to.deep.equal([]);
    expect((await replacement.markCheckpointExecuting(checkpoint.id))?.status).to.equal('executing');
    expect((await replacement.markCheckpointConsumedAndClearContinuation(checkpoint.id, undefined, true))?.status).to.equal('consumed');
    expect((await replacement.getLatestCheckpointForRun('external-parent'))?.continuationDelta).to.deep.equal(checkpoint.continuationDelta);
  });

  it('retains a consumed subagent continuation for a subsequent join and reopens it without changing tool outputs', async () => {
    await knex('runs').insert({ id: 'parent' });
    const checkpoint: RunApprovalCheckpoint = {
      id: 'subagent-checkpoint', runId: 'parent', kind: 'subagent', approvalRequestId: null,
      provider: 'openai_responses', status: 'executing', baseSnapshotRunId: 'parent', baseMessageCount: 1,
      continuationDelta: [{ type: 'function_call', call_id: 'original-call', name: 'subagent_spawn', arguments: '{}' }],
      toolCalls: [{ providerCallId: 'original-call', toolName: 'subagent_spawn', toolArguments: {}, toolArgumentsHash: 'hash',
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'succeeded', output: { id: 'child' } }],
      createdAt: new Date(), updatedAt: new Date(),
    };
    await dao.createVoiceContextCheckpoint(checkpoint);
    const consumed = await dao.markCheckpointConsumedAndClearContinuation(checkpoint.id, undefined, true);
    expect(consumed?.continuationDelta).to.deep.equal(checkpoint.continuationDelta);
    expect(await dao.getActiveCheckpointForRun('parent')).to.be.null;
    const recovered = await dao.getLatestCheckpointForRun('parent');
    expect(recovered?.toolCalls).to.deep.equal(checkpoint.toolCalls);
    await dao.updateCheckpoint({ ...recovered!, kind: 'subagent_join', status: 'context_wait' });
    const executing = await dao.markCheckpointExecuting(checkpoint.id);
    expect(executing?.kind).to.equal('subagent_join');
    expect(executing?.toolCalls[0].output).to.deep.equal({ id: 'child' });
    expect(executing?.continuationDelta).to.deep.equal(checkpoint.continuationDelta);

    const replacementDao = new KnexRunApprovalDao(knex, mediaReferenceRecorder);
    const reclaimed = await replacementDao.markCheckpointExecuting(checkpoint.id);
    expect(reclaimed?.kind).to.equal('subagent_join');
    expect(reclaimed?.toolCalls).to.deep.equal(executing?.toolCalls);
    expect(reclaimed?.continuationDelta).to.deep.equal(executing?.continuationDelta);

    await replacementDao.markCheckpointConsumedAndClearContinuation(checkpoint.id, undefined, true);
    expect(await replacementDao.markCheckpointExecuting(checkpoint.id)).to.be.null;
  });

  async function createAuthority() {
    await knex.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary(); table.string('ownerId'); table.timestamp('expiresAt');
    });
    await knex('runs').insert({ id: 'parent', status: 'running' });
    const authority = { runId: 'parent', ownerId: 'first-worker' };
    await knex('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60_000) });
    return authority;
  }

  it('retains durable subagent execution history with the current authority until its successor is saved', async () => {
    const authority = await createAuthority();
    const checkpoint: RunApprovalCheckpoint = {
      id: 'durable-subagent', runId: 'parent', kind: 'subagent', approvalRequestId: null,
      durableExecution: true, consumedRounds: 1, provider: 'openai_responses', status: 'executing',
      baseSnapshotRunId: 'parent', baseMessageCount: 0,
      continuationDelta: [{ type: 'function_call', call_id: 'original', name: 'subagent_wait', arguments: '{}' }],
      toolCalls: [{ providerCallId: 'original', toolName: 'subagent_wait', toolArguments: {}, toolArgumentsHash: 'hash',
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'pending' }],
      createdAt: new Date(), updatedAt: new Date(),
    };
    await dao.createExecutionCheckpoint(checkpoint, authority);
    await dao.claimCheckpointToolCallsForExecution(checkpoint.id, ['original'], authority);
    await dao.recordCheckpointToolCallResults(checkpoint.id, [{ providerCallId: 'original', executionStatus: 'succeeded', output: { ready: true } }], authority);
    const retained = await dao.markCheckpointConsumedAndClearContinuation(checkpoint.id, authority, true);
    expect(retained?.status).to.equal('executing');
    expect(retained?.durableExecution).to.equal(true);
    expect(retained?.continuationDelta).to.deep.equal(checkpoint.continuationDelta);
    expect(retained?.toolCalls[0].output).to.deep.equal({ ready: true });
    await rejects(dao.createExecutionCheckpoint({ ...checkpoint, id: 'invalid-kind', kind: 'voice_context', consumedRounds: 2 }, authority), RunRecoveryRequiredError);
    await dao.createExecutionCheckpoint({ ...checkpoint, id: 'successor', consumedRounds: 2 }, authority);
    expect((await dao.getCheckpointById(checkpoint.id))?.status).to.equal('consumed');
    expect((await dao.getCheckpointById(checkpoint.id))?.toolCalls[0].output).to.deep.equal({ ready: true });
  });

  it('fences subagent checkpoint recovery, parking, observations and retained consumption against replaced owners', async () => {
    const authority = await createAuthority();
    await knex.schema.createTable('voice_tool_operations', table => {
      table.string('id').primary(); table.string('runId'); table.string('providerCallId');
    });
    const checkpoint: RunApprovalCheckpoint = {
      id: 'fenced-subagent', runId: 'parent', kind: 'subagent', approvalRequestId: null,
      provider: 'openai_responses', status: 'executing', baseSnapshotRunId: 'parent', baseMessageCount: 1,
      continuationDelta: [{ type: 'function_call', call_id: 'original', name: 'subagent_wait', arguments: '{}' }],
      toolCalls: [{ providerCallId: 'original', toolName: 'subagent_wait', toolArguments: {}, toolArgumentsHash: 'hash',
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'executing' }],
      createdAt: new Date(), updatedAt: new Date(),
    };
    await dao.createVoiceContextCheckpoint(checkpoint, authority);
    await knex('run_processing_leases').where({ runId: authority.runId }).update({ ownerId: 'replacement' });
    const staleWrites = [
      () => dao.createVoiceContextCheckpoint({ ...checkpoint, id: 'stale-insert' }, authority),
      () => dao.deferCheckpointToolCalls(checkpoint.id, ['original'], authority),
      () => dao.suspendCheckpointForVoiceContext(checkpoint.id, authority),
      () => dao.updateCheckpoint({ ...checkpoint, status: 'context_wait' }, authority),
      () => dao.markCheckpointExecuting(checkpoint.id, authority),
      () => dao.markCheckpointConsumedAndClearContinuation(checkpoint.id, authority, true),
    ];
    for (const write of staleWrites) await rejects(write, RunRecoveryRequiredError);
    expect(await dao.getCheckpointById('stale-insert')).to.be.null;
    expect((await dao.getCheckpointById(checkpoint.id))?.toolCalls).to.deep.equal(checkpoint.toolCalls);
    expect((await dao.getCheckpointById(checkpoint.id))?.status).to.equal('executing');

    const replacement = { ...authority, ownerId: 'replacement' };
    await dao.deferCheckpointToolCalls(checkpoint.id, ['original'], replacement);
    expect((await dao.getCheckpointById(checkpoint.id))?.toolCalls[0].executionStatus).to.equal('pending');
    await dao.updateCheckpoint({ ...checkpoint, toolCalls: [{ ...checkpoint.toolCalls[0], executionStatus: 'succeeded', output: { ready: true } }] }, replacement);
    await dao.suspendCheckpointForVoiceContext(checkpoint.id, replacement);
    await dao.markCheckpointExecuting(checkpoint.id, replacement);
    const consumed = await dao.markCheckpointConsumedAndClearContinuation(checkpoint.id, replacement, true);
    expect(consumed?.status).to.equal('consumed');
    expect(consumed?.continuationDelta).to.deep.equal(checkpoint.continuationDelta);
    expect(consumed?.toolCalls[0].output).to.deep.equal({ ready: true });
  });

  it("allows one resume claimant and scrubs the continuation when consumed", async () => {
    await insertApproval("approved");

    const firstClaim = await dao.markCheckpointExecuting("checkpoint-1");
    const secondClaim = await dao.markCheckpointExecuting("checkpoint-1");

    expect(firstClaim?.status).to.equal("executing");
    expect(secondClaim).to.be.null;

    const consumed = await dao.markCheckpointConsumedAndClearContinuation("checkpoint-1");

    expect(consumed?.status).to.equal("consumed");
    expect(consumed?.continuationDelta).to.deep.equal([]);

    const row = await knex("run_approval_checkpoints").where({ id: "checkpoint-1" }).first();

    expect(JSON.parse(row.continuationDelta)).to.deep.equal([]);
  });

  it("expires pending requests and scrubs active continuation when a Run is cancelled", async () => {
    await insertApproval("waiting");
    await insertApproval("waiting", {
      checkpointId: "checkpoint-2",
      requestId: "request-2",
      approvalBatchHash: "batch-2",
    });

    const queries: string[] = [];
    const captureQuery = (query: { sql: string }) => queries.push(query.sql);
    knex.on("query", captureQuery);

    try {
      await dao.cancelActiveCheckpointAndClearContinuation("run-1");
    } finally {
      knex.off("query", captureQuery);
    }

    const checkpoint = await dao.getCheckpointById("checkpoint-1");
    const secondCheckpoint = await dao.getCheckpointById("checkpoint-2");
    const request = await dao.getRequestById("request-1");
    const secondRequest = await dao.getRequestById("request-2");

    expect(checkpoint?.status).to.equal("consumed");
    expect(checkpoint?.continuationDelta).to.deep.equal([]);
    expect(secondCheckpoint?.status).to.equal("consumed");
    expect(secondCheckpoint?.continuationDelta).to.deep.equal([]);
    expect(request?.status).to.equal("expired");
    expect(secondRequest?.status).to.equal("expired");
    expect(request?.decidedAt).to.be.instanceOf(Date);
    sinon.assert.calledTwice(mediaReferenceRecorder.replaceReferences as sinon.SinonStub);
    const checkpointSelects = queries.filter(query =>
      query.startsWith("select") && query.includes("run_approval_checkpoints"));

    expect(checkpointSelects).to.have.length(1);

    const requestLockRead = queries.findIndex(query =>
      query.startsWith("select") && query.includes("run_approval_requests"));
    const checkpointLockRead = queries.findIndex(query =>
      query.startsWith("select") && query.includes("run_approval_checkpoints"));

    expect(requestLockRead).to.be.at.least(0);
    expect(requestLockRead).to.be.lessThan(checkpointLockRead);
  });

  it("expires stale pending consent without changing consumed checkpoints or another Run", async () => {
    await insertApproval("approved");
    await dao.markCheckpointExecuting("checkpoint-1");
    await dao.markCheckpointConsumedAndClearContinuation("checkpoint-1");

    const consumed = await dao.getCheckpointById("checkpoint-1");

    await insertApproval("waiting", {
      checkpointId: "checkpoint-2",
      requestId: "request-2",
      approvalBatchHash: "batch-2",
    });
    await knex("runs").insert({ id: "run-2" });
    await knex("run_approval_checkpoints").where({ id: "checkpoint-2" }).update({ runId: "run-2" });
    await knex("run_approval_requests").where({ id: "request-2" }).update({ runId: "run-2" });

    const unrelatedCheckpoint = await dao.getCheckpointById("checkpoint-2");
    const unrelatedRequest = await dao.getRequestById("request-2");

    (mediaReferenceRecorder.replaceReferences as sinon.SinonStub).resetHistory();

    await dao.cancelActiveCheckpointAndClearContinuation("run-1");

    expect((await dao.getRequestById("request-1"))?.status).to.equal("expired");
    expect((await dao.getRequestById("request-1"))?.decidedAt).to.be.instanceOf(Date);
    expect(await dao.getCheckpointById("checkpoint-1")).to.deep.equal(consumed);
    expect(await dao.getCheckpointById("checkpoint-2")).to.deep.equal(unrelatedCheckpoint);
    expect(await dao.getRequestById("request-2")).to.deep.equal(unrelatedRequest);

    sinon.assert.notCalled(mediaReferenceRecorder.replaceReferences as sinon.SinonStub);
  });

  for (const unavailable of ["consumed", "missing"] as const)
    for (const decision of ["approved", "rejected"] as const)
      it(`does not decide or revive a ${unavailable} checkpoint (${decision})`, async () => {
        await insertApproval("approved");

        if (unavailable === "consumed") {
          await dao.markCheckpointExecuting("checkpoint-1");
          await dao.markCheckpointConsumedAndClearContinuation("checkpoint-1");
        } else {
          // Model a legacy inconsistent reference; the production FK normally prevents it.
          await knex.raw("PRAGMA foreign_keys = OFF");

          try {
            await knex("run_approval_requests").where({ id: "request-1" }).update({ checkpointId: "missing-checkpoint" });
          } finally {
            await knex.raw("PRAGMA foreign_keys = ON");
          }
        }

        const checkpoint = await dao.getCheckpointById("checkpoint-1");
        const pending = await dao.getRequestById("request-1");

        expect(await dao.markRequestDecided({
          approvalRequestId: "request-1",
          status: decision,
          decidedAt: new Date(),
          decidedByUserId: "user-1"
        })).to.be.null;

        expect(await dao.getRequestById("request-1")).to.deep.equal(pending);
        expect(await dao.getCheckpointById("checkpoint-1")).to.deep.equal(checkpoint);

        await dao.cancelActiveCheckpointAndClearContinuation("run-1");

        expect((await dao.getRequestById("request-1"))?.status).to.equal("expired");
      });

  for (const decision of ['approved', 'rejected'] as const)
    for (const state of [
      { status: 'running', cancelRequestedAt: new Date() },
      { status: 'cancelled' }, { status: 'completed' }, { status: 'failed' },
    ])
      it(`atomically refuses ${decision} after persisted ${state.status}${state.cancelRequestedAt ? ' cancellation' : ''}`, async () => {
        await insertApproval('waiting');
        const before = await dao.getRequestById('request-1');
        const checkpoint = await dao.getCheckpointById('checkpoint-1');
        // A decision may have passed application admission before this committed change.
        await knex('runs').where({ id: 'run-1' }).update(state);

        expect(await dao.markRequestDecided({
          approvalRequestId: 'request-1', status: decision,
          decidedByUserId: 'user-1', decidedAt: new Date()
        })).to.be.null;
        expect(await dao.getRequestById('request-1')).to.deep.equal(before);
        expect(await dao.getCheckpointById('checkpoint-1')).to.deep.equal(checkpoint);
      });

  async function pendingApprovalEvents() {
    await insertApproval('waiting');
    await createRunEvents(knex);
    await createProjections(knex);
    await createRunSequences(knex);
    const events = new KnexRunEventDao({ debug() {}, info() {}, warn() {}, error() {} }, knex, mediaReferenceRecorder);
    const required = {
      id: 'required', runId: 'run-1', type: 'approval.required', createdAt: new Date(),
      payload: { approvalRequestId: 'request-1', checkpointId: 'checkpoint-1' },
    };
    const decide = () => dao.markRequestDecided({
      approvalRequestId: 'request-1', status: 'approved', decidedByUserId: 'user-1',
      decidedAt: new Date(), decisionEventId: 'decision',
    });
    return { events, required, decide };
  }

  it('only appends a matching pending request and orders it before the decision', async () => {
    const { events, required, decide } = await pendingApprovalEvents();
    await knex('runs').insert({ id: 'other' });
    expect(await events.appendForPendingApproval({ ...required, runId: 'other' }, 'request-1')).to.be.null;
    expect(await events.appendForPendingApproval(required, 'missing')).to.be.null;
    await knex('runs').where({ id: required.runId }).update({ cancelRequestedAt: new Date() });
    expect(await events.appendForPendingApproval(required, 'request-1')).to.be.null;
    await knex('runs').where({ id: required.runId }).update({ cancelRequestedAt: null, status: 'cancelled' });
    expect(await events.appendForPendingApproval(required, 'request-1')).to.be.null;
    expect(await knex('run_event_sequences')).to.be.empty;

    await knex('runs').where({ id: required.runId }).update({ status: 'running' });
    expect(await events.appendForPendingApproval(required, 'request-1')).to.deep.equal({ ...required, sequence: 1 });
    expect((await decide())?.decisionEvent?.sequence).to.equal(2);
    expect(await events.appendForPendingApproval({ ...required, id: 'late' }, 'request-1')).to.be.null;
    expect((await events.list(required.runId)).map(event => event.type)).to.deep.equal(['approval.required', 'approval.approved']);
    expect((await knex('run_event_sequences').first()).lastSequence).to.equal(2);
  });

  it('rolls back the request event and sequence on attachment failure so the decision replays without a gap', async () => {
    const { events, required, decide } = await pendingApprovalEvents();
    const attach = sinon.stub().resolves();
    attach.onFirstCall().rejects(new Error('attachment failed'));
    mediaReferenceRecorder.addReferences = attach;
    await rejects(events.appendForPendingApproval(required, 'request-1'), /attachment failed/);
    expect(await events.list(required.runId)).to.be.empty;
    expect(await knex('run_event_sequences')).to.be.empty;
    expect((await decide())?.decisionEvent?.sequence).to.equal(1);
    expect((await events.list(required.runId)).map(event => [event.type, event.sequence])).to.deep.equal([['approval.approved', 1]]);
  });

  for (const status of ['approved', 'rejected'] as const) {
    it(`stores the ${status} event with the checkpoint or rolls back all three writes`, async () => {
      await insertApproval('waiting');
      await createRunEvents(knex);
      await createProjections(knex);
      await createRunSequences(knex);
      const decide = () => dao.markRequestDecided({
        approvalRequestId: 'request-1', status, decidedByUserId: 'user-1',
        decidedAt: new Date(), decisionEventId: 'decision-event',
      });
      await knex.raw("CREATE TRIGGER fail_event BEFORE INSERT ON run_events BEGIN SELECT RAISE(ABORT, 'event failed'); END");
      await rejects(decide(), /event failed/);
      expect((await dao.getRequestById('request-1'))?.status).to.equal('pending');
      expect((await dao.getCheckpointById('checkpoint-1'))?.status).to.equal('waiting');
      expect(await knex('run_event_sequences')).to.be.empty;

      await knex.raw('DROP TRIGGER fail_event');
      const decided = await decide();
      expect(decided?.decisionEvent).to.include({ id: 'decision-event', type: `approval.${status}`, sequence: 1 });
      expect(await decide()).to.equal(null);
      const events = await knex('run_events');
      expect(events).to.have.length(1);
      expect(JSON.parse(events[0].payload)).to.deep.equal({
        approvalRequestId: 'request-1', checkpointId: 'checkpoint-1', gatedToolCalls: decided?.gatedToolCalls,
      });
      expect((await dao.getCheckpointById('checkpoint-1'))?.status).to.equal(status);
      expect(await dao.getRequestById('request-1')).not.to.have.property('decisionEvent');
    });
  }

  for (const status of ['queued', 'running'])
    it(`records a normal ${status} approval with Run, request, checkpoint lock ordering`, async () => {
      await insertApproval('waiting');
      await knex('runs').where({ id: 'run-1' }).update({ status });

      const queries: string[] = [];
      const capture = (query: { sql: string }) => queries.push(query.sql);
      knex.on('query', capture);

      try {
        const decided = await dao.markRequestDecided({
          approvalRequestId: 'request-1', status: 'approved',
          decidedByUserId: 'user-1', decidedAt: new Date()
        });

        expect(decided?.status).to.equal('approved');
      } finally {
        knex.off('query', capture);
      }

      const runRead = queries.findIndex(query => /from [`"]?runs[`"]?/.test(query));
      const requestRead = queries.findIndex(query => /from [`"]?run_approval_requests[`"]?/.test(query)
        && !/from [`"]?runs[`"]?/.test(query));
      const checkpointRead = queries.findIndex(query => /from [`"]?run_approval_checkpoints[`"]?/.test(query));

      expect(runRead).to.be.at.least(0);
      expect(requestRead).to.be.greaterThan(runRead);
      expect(checkpointRead).to.be.greaterThan(requestRead);
    });

  it("serializes pending cancellation against claims and preserves claimed/rejected/terminal calls", async () => {
    await insertApproval("approved");

    const base = {
      toolName: "snapshot",
      toolArguments: {},
      toolArgumentsHash: "hash",
      approvalRequired: true,
      approvalStatus: "approved",
      executionStatus: "pending"
    };
    const calls = [{
      ...base,
      providerCallId: "pending"
    }, {
      ...base,
      providerCallId: "claimed"
    },
    {
      ...base,
      providerCallId: "completed",
      executionStatus: "succeeded",
      output: 114
    },
    {
      ...base,
      providerCallId: "rejected",
      approvalStatus: "rejected"
    },
    {
      ...base,
      providerCallId: "uncertain",
      error: { code: "uncertain" }
    }];

    await knex("run_approval_checkpoints").where({ id: "checkpoint-1" }).update({ toolCalls: JSON.stringify(calls) });
    await dao.claimCheckpointToolCallsForExecution("checkpoint-1", ["claimed"]);
    await dao.cancelActiveCheckpointAndClearContinuation("run-1");

    const first = await dao.getCheckpointById("checkpoint-1");

    expect(first?.toolCalls[0]).to.include({ executionStatus: "skipped" });
    expect(first?.toolCalls[0].error).to.deep.include({ code: "tool_call_cancelled_before_execution" });
    expect(first?.toolCalls[1].executionStatus).to.equal("executing");
    expect(first?.toolCalls[2]).to.include({ executionStatus: "succeeded", output: 114 });
    expect(first?.toolCalls[3]).to.deep.equal(calls[3]);
    expect(first?.toolCalls[4]).to.deep.equal(calls[4]);

    try {
      await dao.claimCheckpointToolCallsForExecution("checkpoint-1", ["pending"]);

      expect.fail("Cancelled call must not be claimed");
    } catch (error) {
      expect((error as Error).message).to.include("already been consumed");
    }

    await dao.cancelActiveCheckpointAndClearContinuation("run-1");

    expect((await dao.getCheckpointById("checkpoint-1"))?.toolCalls).to.deep.equal(first?.toolCalls);
  });

  it("reads retained consumed tool outcomes only within the requested Run and without continuation payloads", async () => {
    await insertApproval("approved");
    await knex("run_approval_checkpoints").where({ id: "checkpoint-1" }).update({
      toolCalls: JSON.stringify([{
        providerCallId: "call-1", toolName: "snapshot", toolArguments: {}, toolArgumentsHash: "hash",
        approvalRequired: true, approvalStatus: "approved", executionStatus: "succeeded", output: { ok: true },
      }])
    });
    await dao.markCheckpointExecuting("checkpoint-1");
    await dao.markCheckpointConsumedAndClearContinuation("checkpoint-1");

    expect(await dao.getActiveCheckpointForRun("run-1")).to.be.null;
    const retained = await dao.getToolCallCheckpointsForRun("run-1");

    expect(retained).to.have.length(1);
    expect(retained[0]).to.have.all.keys("id", "runId", "provider", "toolCalls");
    expect(retained[0].toolCalls[0]).to.include({ providerCallId: "call-1", executionStatus: "succeeded" });
    expect(retained[0].toolCalls[0].output).to.deep.equal({ ok: true });

    expect(await dao.getToolCallCheckpointsForRun("other-run")).to.deep.equal([]);
  });

  it("accepts repeated terminal results after JSONB reorders nested output and error keys", async () => {
    await insertApproval("approved");
    await knex("run_approval_checkpoints").where({ id: "checkpoint-1" }).update({ toolCalls: JSON.stringify([{
      providerCallId: "call-1", toolName: "subagent_spawn", toolArguments: {}, toolArgumentsHash: "hash",
      approvalRequired: false, approvalStatus: "not_required", executionStatus: "executing",
    }]) });
    const first = await dao.recordCheckpointToolCallResults("checkpoint-1", [{
      providerCallId: "call-1", executionStatus: "failed",
      output: { id: "worker", details: { state: "open", assignments: [{ id: "child", status: "queued" }] } },
      error: { code: "retryable", details: { message: "Try again", retryable: true } },
    }]);

    const repeated = await dao.recordCheckpointToolCallResults("checkpoint-1", [{
      providerCallId: "call-1", executionStatus: "failed",
      output: { details: { assignments: [{ status: "queued", id: "child" }], state: "open" }, id: "worker" },
      error: { details: { retryable: true, message: "Try again" }, code: "retryable" },
    }]);

    expect(repeated.toolCalls).to.deep.equal(first.toolCalls);
  });

  for (const field of ["output", "error"] as const)
    for (const changed of [[{ value: 2 }, { value: 1 }], [{ value: 1 }, { value: 3 }]])
      it(`rejects changed terminal ${field} values or array order (${JSON.stringify(changed)})`, async () => {
        await insertApproval("approved");
        await knex("run_approval_checkpoints").where({ id: "checkpoint-1" }).update({ toolCalls: JSON.stringify([{
          providerCallId: "call-1", toolName: "subagent_spawn", toolArguments: {}, toolArgumentsHash: "hash",
          approvalRequired: false, approvalStatus: "not_required", executionStatus: "failed",
          [field]: { items: [{ value: 1 }, { value: 2 }] },
        }]) });
        const before = await dao.getCheckpointById("checkpoint-1");

        await rejects(dao.recordCheckpointToolCallResults("checkpoint-1", [{
          providerCallId: "call-1", executionStatus: "failed", [field]: { items: changed },
        }]), /already has terminal output/);

        expect(await dao.getCheckpointById("checkpoint-1")).to.deep.equal(before);
      });

  async function insertApproval(
    status: "waiting" | "approved",
    ids: {
      checkpointId: string;
      requestId: string;
      approvalBatchHash: string;
    } = {
        checkpointId: "checkpoint-1",
        requestId: "request-1",
        approvalBatchHash: "batch-1",
      },
  ): Promise<void> {
    const now = new Date();

    await knex("runs").insert({ id: "run-1" }).onConflict("id").ignore();
    await knex("run_approval_checkpoints").insert({
      id: ids.checkpointId,
      runId: "run-1",
      approvalRequestId: ids.requestId,
      provider: "anthropic_messages",
      status,
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: JSON.stringify([{ ciphertext: "opaque" }]),
      toolCalls: JSON.stringify([]),
      createdAt: now,
      updatedAt: now,
    });
    await knex("run_approval_requests").insert({
      id: ids.requestId,
      runId: "run-1",
      userId: "user-1",
      checkpointId: ids.checkpointId,
      approvalBatchHash: ids.approvalBatchHash,
      gatedToolCalls: JSON.stringify([]),
      status: "pending",
      summary: "Approve action",
      createdAt: now,
    });
  }
});
