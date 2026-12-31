import { rejects, equal, deepEqual } from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { KnexRunApprovalDao } from './KnexRunApprovalDao.js';
import { up as createApprovalTables } from '../../db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import type { MediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';
import type { RunApprovalVoiceChildAuthority } from '../../../../domain/models/runs/RunApproval.js';

describe('Canonical voice child approval authority in SQLite', () => {
  let db: Knex;
  let dao: KnexRunApprovalDao;
  const authority: RunApprovalVoiceChildAuthority = {
    sessionId: 'session',
    conversationId: 'parent-conversation',
    epoch: 2,
    generation: 3,
    contextRevision: 9,
    parentDelegationId: 'parent-delegation',
    decisionDelegationId: 'decision-delegation',
    messageId: 'user-decision',
    taskId: 'task',
    taskRevision: 2,
    parentRunId: 'parent',
    rootRunId: 'parent',
    childRunId: 'child',
    subagentId: 'worker',
    childConversationId: 'child-conversation',
    admissionSequence: 7,
    checkpointId: 'checkpoint',
    fingerprint: 'offered-fingerprint',
  };
  const target = {
    runId: 'child',
    parentRunId: 'parent',
    rootRunId: 'parent',
    subagentId: 'worker',
    conversationId: 'child-conversation',
    admissionSequence: 7
  };
  const calls = [{ providerCallId: 'call', toolName: 'calculator', toolArgumentsHash: 'exact-arguments' }];

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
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
    await createApprovalTables(db);
    await db.schema.createTable('voice_sessions', table => {
      table.string('sessionId').primary();
      table.string('userId');
      table.string('conversationId');
      table.integer('epoch');
      table.integer('generation');
      table.string('status');
      table.bigInteger('leaseExpiresAt');
      table.text('state');
    });
    await db.schema.createTable('voice_task_controls', table => {
      table.string('sessionId');
      table.string('userId');
      table.string('taskId');
      table.text('state');
    });
    await db.schema.createTable('run_execution_snapshots', table => {
      table.string('runId').primary();
      table.text('payload');
    });
    await db.schema.createTable('subagent_admissions', table => {
      table.string('runId').primary();
      table.string('userId');
      table.string('parentRunId');
      table.string('rootRunId');
      table.string('subagentId');
      table.string('state');
      table.integer('sequence');
    });
    await db.schema.createTable('subagents', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('conversationId');
      table.string('lifecycle');
      table.string('currentRunId');
      table.string('parentRunId');
      table.string('rootRunId');
    });
    await db.schema.createTable('voice_delegations', table => {
      table.string('id').primary();
      table.string('sessionId');
      table.text('delegation');
    });
    const recorder = {
      addReferences: sinon.stub().resolves(),
      replaceReferences: sinon.stub().resolves(),
      deleteReferences: sinon.stub().resolves(),
      deleteReferencesForOwners: sinon.stub().resolves()
    } satisfies MediaReferenceRecorder;

    dao = new KnexRunApprovalDao(db, recorder);
  });
  afterEach(async () => {
    await db.destroy();
  });

  async function seed(status: 'approved' | 'rejected') {
    await db('runs').insert([
      { id: 'parent', userId: 'owner', conversationId: 'parent-conversation', status: 'running' },
      {
        id: 'child',
        userId: 'owner',
        conversationId: 'child-conversation',
        status: 'running',
        parentRunId: 'parent',
        rootRunId: 'parent',
        subagentId: 'worker'
      },
    ]);
    const session = {
      status: 'active',
      supportsSubagents: true,
      contextRevision: 9,
      conversationId: 'parent-conversation'
    };

    await db('voice_sessions').insert({
      sessionId: 'session',
      userId: 'owner',
      conversationId: 'parent-conversation',
      epoch: 2,
      generation: 3,
      status: 'active',
      leaseExpiresAt: Date.now() + 60000,
      state: JSON.stringify(session)
    });
    await db('voice_task_controls').insert({
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task',
      state: JSON.stringify({
        taskId: 'task', taskRevision: 2, runId: 'parent', state: 'active', holds: []
      })
    });
    await db('run_execution_snapshots').insert({
      runId: 'parent',
      payload: JSON.stringify({
        runId: 'parent',
        userId: 'owner',
        subagentCoordination: true,
        voice: { sessionId: 'session', taskId: 'task', taskRevision: 2 }
      })
    });
    await db('subagent_admissions').insert({
      runId: 'child',
      userId: 'owner',
      parentRunId: 'parent',
      rootRunId: 'parent',
      subagentId: 'worker',
      sequence: 7,
      state: 'running'
    });
    // Origin belongs to an earlier Run: only the current admission grants this assignment's authority.
    await db('subagents').insert({
      id: 'worker',
      userId: 'owner',
      conversationId: 'child-conversation',
      lifecycle: 'open',
      currentRunId: 'child',
      parentRunId: 'old-origin',
      rootRunId: 'old-origin'
    });
    await db('voice_delegations').insert([
      {
        id: 'parent-delegation',
        sessionId: 'session',
        delegation: JSON.stringify({
          id: 'parent-delegation',
          runId: 'parent',
          taskId: 'task',
          taskRevision: 2,
          status: 'dispatched',
          runAdmitted: true,
          childApprovalOffers: {
            request: {
              target,
              requestId: 'request',
              checkpointId: 'checkpoint',
              toolCalls: calls,
              fingerprint: 'offered-fingerprint',
              epoch: 2,
              generation: 3,
              contextRevision: 8,
              accepted: true,
              voiceEligible: true
            }
          }
        })
      },
      {
        id: 'decision-delegation',
        sessionId: 'session',
        delegation: JSON.stringify({
          resolvedInput: {
            messageId: 'user-decision', contextRevision: 9
          },
          approvalDecision: {
            requestId: 'request',
            runId: 'child',
            fingerprint: 'offered-fingerprint',
            action: status === 'approved' ? 'approve' : 'reject',
            messageId: 'user-decision',
            contextRevision: 9,
            epoch: 2,
            state: 'sent',
            childTarget: target,
            parentTask: { taskId: 'task', taskRevision: 2 }
          }
        })
      },
    ]);
    const now = new Date();

    await dao.createApprovalWithCheckpoint({
      request: {
        id: 'request',
        runId: 'child',
        userId: 'owner',
        checkpointId: 'checkpoint',
        approvalBatchHash: 'batch',
        gatedToolCalls: calls.map(call => ({ ...call, summary: 'Multiply exact values' })),
        status: 'pending',
        summary: 'Calculator',
        createdAt: now
      },
      checkpoint: {
        id: 'checkpoint',
        runId: 'child',
        approvalRequestId: 'request',
        provider: 'openai_responses',
        status: 'waiting',
        baseSnapshotRunId: 'child',
        baseMessageCount: 1,
        continuationDelta: [],
        toolCalls: calls.map(call => ({
          ...call,
          toolArguments: { left: 23, right: 17 },
          approvalRequired: true,
          approvalStatus: 'pending',
          executionStatus: 'pending'
        })),
        createdAt: now,
        updatedAt: now
      }
    });
  }
  async function jsonChange(table: string, key: Record<string, string>, field: string, change: (value: Record<string, unknown>) => void) {
    const row = await db(table).where(key).first();
    const value = JSON.parse(row[field]) as Record<string, unknown>;

    change(value);
    await db(table).where(key).update({ [field]: JSON.stringify(value) });
  }
  const task = (change: (value: Record<string, unknown>) => void) => jsonChange('voice_task_controls', { taskId: 'task' }, 'state', change);
  const parent = (change: (value: Record<string, unknown>) => void) => jsonChange('voice_delegations', { id: 'parent-delegation' }, 'delegation', change);
  const decision = (change: (value: Record<string, unknown>) => void) => jsonChange('voice_delegations', { id: 'decision-delegation' }, 'delegation', change);
  const offer = (change: (value: Record<string, unknown>) => void) => parent(value => change((value.childApprovalOffers as Record<string, Record<string, unknown>>).request));
  const changes: Array<[string, () => Promise<unknown>]> = [
    ['ended session', () => db('voice_sessions').update({ status: 'closed' })],
    ['expired session', () => db('voice_sessions').update({ leaseExpiresAt: 1 })],
    ['reconnected epoch', () => db('voice_sessions').update({ epoch: 3 })],
    ['replaced generation', () => db('voice_sessions').update({ generation: 4 })],
    ['changed context', () => jsonChange('voice_sessions', {}, 'state', value => {
      value.contextRevision = 10;
    })],
    ['missing child capability', () => jsonChange('voice_sessions', {}, 'state', value => {
      value.supportsSubagents = false;
    })],
    ['foreign session owner', () => db('voice_sessions').update({ userId: 'foreign' })],
    ['clarification hold', () => task(value => {
      value.hold = { id: 'question' };
    })],
    ['multiple clarification holds', () => task(value => {
      value.holds = [{ id: 'question' }];
    })],
    ['correction before child cancellation', () => task(value => {
      value.state = 'correcting';
    })],
    ['task cancellation before Run cancellation', () => task(value => {
      value.state = 'cancelled';
    })],
    ['new task revision', () => task(value => {
      value.taskRevision = 3;
    })],
    ['replacement parent', () => task(value => {
      value.runId = 'replacement';
    })],
    ['parent cancellation', () => db('runs').where({ id: 'parent' }).update({ cancelRequestedAt: 'cancelled' })],
    ['terminal parent', () => db('runs').where({ id: 'parent' }).update({ status: 'completed' })],
    ['foreign parent owner', () => db('runs').where({ id: 'parent' }).update({ userId: 'foreign' })],
    ['foreign parent conversation', () => db('runs').where({ id: 'parent' }).update({ conversationId: 'foreign' })],
    ['foreign parent root', () => db('runs').where({ id: 'parent' }).update({ rootRunId: 'foreign' })],
    ['child cancellation', () => db('runs').where({ id: 'child' }).update({ cancelRequestedAt: 'cancelled' })],
    ['terminal child', () => db('runs').where({ id: 'child' }).update({ status: 'cancelled' })],
    ['foreign child owner', () => db('runs').where({ id: 'child' }).update({ userId: 'foreign' })],
    ['sibling parent', () => db('runs').where({ id: 'child' }).update({ parentRunId: 'sibling' })],
    ['sibling root', () => db('runs').where({ id: 'child' }).update({ rootRunId: 'sibling' })],
    ['sibling worker', () => db('runs').where({ id: 'child' }).update({ subagentId: 'sibling' })],
    ['foreign child conversation', () => db('runs').where({ id: 'child' }).update({ conversationId: 'foreign' })],
    ['settled admission', () => db('subagent_admissions').update({ state: 'settled' })],
    ['replacement admission sequence', () => db('subagent_admissions').update({ sequence: 8 })],
    ['foreign admission parent', () => db('subagent_admissions').update({ parentRunId: 'foreign' })],
    ['foreign admission root', () => db('subagent_admissions').update({ rootRunId: 'foreign' })],
    ['closed worker', () => db('subagents').update({ lifecycle: 'closed' })],
    ['reassigned worker', () => db('subagents').update({ currentRunId: 'replacement' })],
    ['superseded delegation', () => parent(value => {
      value.status = 'superseded';
    })],
    ['unadmitted parent', () => parent(value => {
      value.runAdmitted = false;
    })],
    ['unacknowledged readback', () => offer(value => {
      value.accepted = false;
    })],
    ['UI-only readback', () => offer(value => {
      value.voiceEligible = false;
    })],
    ['old readback generation', () => offer(value => {
      value.generation = 2;
    })],
    ['decision predating readback', () => offer(value => {
      value.contextRevision = 9;
    })],
    ['changed readback checkpoint', () => offer(value => {
      value.checkpointId = 'replacement';
    })],
    ['changed readback arguments', () => offer(value => {
      value.toolCalls = [{ ...calls[0], toolArgumentsHash: 'changed' }];
    })],
    ['changed readback fingerprint', () => offer(value => {
      value.fingerprint = 'changed';
    })],
    ['missing durable decision claim', () => decision(value => {
      delete value.approvalDecision;
    })],
    ['different canonical user message', () => decision(value => {
      value.resolvedInput = { messageId: 'earlier', contextRevision: 9 };
    })],
    ['already confirmed decision', () => decision(value => {
      (value.approvalDecision as Record<string, unknown>).state = 'confirmed';
    })],
  ];

  for (const status of ['approved', 'rejected'] as const) {
    const decide = () => dao.markRequestDecided({
      approvalRequestId: 'request',
      status,
      decidedByUserId: 'owner',
      decidedAt: new Date(),
      voiceChildAuthority: authority
    });

    it(`records only the exact current ${status} request and revalidates before dispatch`, async () => {
      await seed(status);
      equal((await decide())?.status, status);
      equal((await dao.getRequestById('request'))?.metadata?.voiceChildDispatchReady, false);
      await dao.assertVoiceChildApprovalAuthority({ runId: 'child', approvalRequestId: 'request', userId: 'owner', status, authority });
      equal((await dao.getRequestById('request'))?.metadata?.voiceChildDispatchReady, true);
      equal((await dao.getCheckpointById('checkpoint'))?.toolCalls[0].approvalStatus, status);
      equal((await dao.getRequestById('request'))?.metadata?.voiceChildAuthority, undefined);
      equal(await decide(), null);
    });

    for (const [name, change] of changes)
      it(`refuses ${status} after ${name} without changing the request or checkpoint`, async () => {
        await seed(status);
        await change();
        const before = [await dao.getRequestById('request'), await dao.getCheckpointById('checkpoint')];

        await rejects(decide(), /Voice child approval authority changed/);
        deepEqual([await dao.getRequestById('request'), await dao.getCheckpointById('checkpoint')], before);
      });

    it(`refuses dispatch when a hold arrives after the ${status} decision committed`, async () => {
      await seed(status);
      await decide();
      await task(value => {
        value.hold = { id: 'new-question' };
      });
      await rejects(dao.assertVoiceChildApprovalAuthority({ runId: 'child', approvalRequestId: 'request', userId: 'owner', status, authority }),
        /Voice child approval authority changed/);
      equal((await dao.getRequestById('request'))?.status, status);
      equal((await dao.getRequestById('request'))?.metadata?.voiceChildDispatchReady, false);
    });
  }
});
