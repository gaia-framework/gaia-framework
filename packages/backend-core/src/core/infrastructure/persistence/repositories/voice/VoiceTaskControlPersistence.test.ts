import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import { KnexMediaReferenceRecorder } from '../media/KnexMediaReferenceRecorder.js';
import { KnexRunDao } from '../../dao/knex/KnexRunDao.js';
import { voiceProposalHash } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { randomUUID, createHash } from 'node:crypto';
import { up } from '../../db/knex/migrations/realtime/20260913000100_add_voice_task_control.js';
import { up as operationsUp } from '../../db/knex/migrations/realtime/20260911000300_add_voice_tool_operations.js';
import { up as requestsUp } from '../../db/knex/migrations/realtime/20260914000100_add_voice_request_context.js';
import { KnexVoiceSessionRepository } from './KnexVoiceSessionRepository.js';
import { KnexVoiceToolOperationRepository } from './KnexVoiceToolOperationRepository.js';
import { synchronizeVoiceTask } from './VoiceTaskControlPersistence.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import type { VoiceIdentity, VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceToolOperation } from '../../../../domain/ports/repositories/voice/VoiceToolOperationRepository.js';

for (const client of ['better-sqlite3', ...(process.env.GAIA_TEST_VOICE_PG_PORT ? ['pg'] : [])])
  describe(`Durable voice task authority and operation ordering (${client})`, () => {
    let db: Knex;
    let sessions: KnexVoiceSessionRepository;
    let operations: KnexVoiceToolOperationRepository;
    let schema: string;
    const identity: VoiceIdentity = {
      sessionId: 'session',
      userId: 'owner',
      conversationId: 'conversation',
      epoch: 1,
      generation: 1
    };
    const record: VoiceDelegationRecord = {
      ...identity,
      id: 'delegation',
      taskId: 'task',
      taskRevision: 1,
      revision: 0,
      runId: 'run',
      providerDelegationId: 'provider',
      contextRevision: 1,
      status: 'claimed',
      offsetMs: 0,
      resultDelivered: false
    };
    const operation: VoiceToolOperation = {
      id: 'operation',
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task',
      taskRevision: 1,
      runId: 'run',
      providerCallId: 'call',
      functionName: 'weather',
      state: 'started'
    };

    beforeEach(async () => {
      schema = `voice_test_${randomUUID().replaceAll('-', '')}`;
      db = client === 'pg' ? createKnex({
        client,
        searchPath: [schema],
        connection: {
          host: '127.0.0.1',
          port: Number(process.env.GAIA_TEST_VOICE_PG_PORT),
          database: 'gaia_voice_acceptance',
          user: 'postgres',
          password: 'disposable_voice_test'
        }
      })
        : createKnex({ client, connection: { filename: ':memory:' }, useNullAsDefault: true });

      if (client === 'pg')
        await db.raw('CREATE SCHEMA ??', [schema]);

      await db.schema.createTable('voice_sessions', table => {
        table.string('sessionId').primary();
        table.string('userId');
        table.integer('epoch');
        table.integer('generation');
        table.string('status').defaultTo('active');
        table.text('state');
        table.bigInteger('leaseExpiresAt').defaultTo(0);
      });
      await db.schema.createTable('run_approval_checkpoints', table => {
        table.string('id').primary();
        table.string('approvalRequestId').notNullable();
      });
      await db.schema.createTable('voice_delegations', table => {
        table.string('id').primary();
        table.string('sessionId');
        table.string('runId');
        table.string('status');
        table.integer('revision').defaultTo(0);
        table.text('delegation');
        table.integer('epoch');
        table.string('providerDelegationId');
        table.unique(['sessionId', 'epoch', 'providerDelegationId']);
      });
      await db.schema.createTable('voice_task_dispatches', table => {
        table.string('delegationId').primary();
        table.string('state');
        table.string('leaseToken');
        table.bigInteger('leaseExpiresAt');
      });
      await up(db);
      await operationsUp(db);
      await requestsUp(db);
      await db('voice_sessions').insert({
        sessionId: 'session',
        userId: 'owner',
        epoch: 1,
        generation: 1
      });

      const references = {
        addReferences: sinon.stub(),
        replaceReferences: sinon.stub(),
        deleteReferences: sinon.stub(),
        deleteReferencesForOwners: sinon.stub()
      };
      sessions = new KnexVoiceSessionRepository(db, references);
      operations = new KnexVoiceToolOperationRepository(db);

      await db.transaction(trx => synchronizeVoiceTask(trx, identity, { ...record }));
      await db('voice_delegations').insert({
        id: record.id,
        sessionId: identity.sessionId,
        runId: record.runId,
        status: 'dispatched',
        revision: 0,
        delegation: JSON.stringify({ ...record, status: 'dispatched' })
      });
    });

    afterEach(async () => {
      if (client === 'pg')
        await db.raw('DROP SCHEMA ?? CASCADE', [schema]);

      await db.destroy();
    });

    for (const changed of ['trigger', 'modifier', 'overlapping reply']) it('fences canonical and projected changes to the ' + changed, async () => {
      const paused = changed !== 'trigger';
      const session = { ...identity, status: 'active', contextRevision: 4 };
      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ state: JSON.stringify(session) });
      await db.schema.createTable('messages', table => {
        table.string('id').primary();
        table.string('conversationId');
        table.string('role');
        table.text('content');
      });
      await db.schema.createTable('voice_entry_projections', table => {
        table.string('id').primary();
        table.string('sessionId');
        table.text('entry');
      });
      await db.schema.createTable('runs', table => {
        table.string('id').primary();
        for (const key of ['userId', 'conversationId', 'triggerMessageId', 'engineType', 'status']) table.string(key);
        table.timestamp('createdAt');
        table.timestamp('updatedAt');
      });
      const text = 'Look up Detroit.';
      const messageId = 'input';
      const entry = { id: 'entry', messageId, revision: 1, speaker: 'user', text };
      const content = (value: string) => JSON.stringify([{ type: 'text', text: value }]);
      await db('messages').insert({ id: messageId, conversationId: identity.conversationId, role: 'user', content: content(text) });
      await db('voice_entry_projections').insert({ sessionId: identity.sessionId, id: entry.id, entry: JSON.stringify(entry) });
      const modifier = { ...entry, id: 'modifier-entry', messageId: 'modifier', text: 'And tomorrow.' };
      if (paused) {
        await db('messages').insert({ id: modifier.messageId, conversationId: identity.conversationId, role: 'user', content: content(modifier.text) });
        await db('voice_entry_projections').insert({ sessionId: identity.sessionId, id: modifier.id, entry: JSON.stringify(modifier) });
      }
      const reply = { ...entry, id: 'reply-entry', messageId: 'reply', speaker: 'assistant', text: 'Mm-hmm.' };
      const overlap = changed === 'overlapping reply';
      if (overlap) {
        await db('messages').insert({ id: reply.messageId, conversationId: identity.conversationId, role: reply.speaker, content: content(reply.text) });
        await db('voice_entry_projections').insert({ sessionId: identity.sessionId, id: reply.id, entry: JSON.stringify(reply) });
      }
      const revised = overlap ? reply : paused ? modifier : entry;
      const proposal = { name: operation.functionName, arguments: '{}', messageId, runId: record.runId, contextRevision: 4,
        caption: { entryId: entry.id, revision: 1, following: paused
          ? [...(overlap ? [{ entryId: reply.id, messageId: reply.messageId, revision: reply.revision, assistantTextHash: voiceProposalHash(reply.text) }] : []),
            { entryId: modifier.id, messageId: modifier.messageId, revision: modifier.revision }] : undefined },
        sourceHash: voiceProposalHash(paused ? [text, modifier.text].join('\n') : text), contextHash: '', schemaHash: '' };
      const run = { id: record.runId, userId: identity.userId, conversationId: identity.conversationId, triggerMessageId: messageId,
        status: 'queued' as const, engineType: 'native' as const, createdAt: new Date(), updatedAt: new Date() };
      const runs = new KnexRunDao(sinon.createStubInstance(WinstonLoggerService), db, new KnexMediaReferenceRecorder());
      // Intake already captured the old text. The canonical write wins before the insert transaction.
      await db('messages').where({ id: revised.messageId }).update({ content: content('Cancel that.') });
      await assert.rejects(runs.saveWithVoiceProposal(run, identity.sessionId, proposal), { code: 'voice_input_changed' });
      assert.equal(await db('runs').first('id'), undefined);

      await db('messages').where({ id: revised.messageId }).update({ content: content(revised.text) });
      await runs.saveWithVoiceProposal(run, identity.sessionId, proposal);
      await operations.assertProposalCurrent(operation, proposal);
      // The projection can advance before the edited canonical message is materialized.
      await db('voice_entry_projections').where({ id: revised.id }).update({ entry: JSON.stringify({ ...revised, revision: 2, text: 'Actually, Boston.' }) });
      await Promise.all([
        assert.rejects(operations.claim(operation, proposal), VoiceContextSuspended),
        assert.rejects(operations.assertProposalCurrent(operation, proposal), VoiceContextSuspended)
      ]);
      assert.deepEqual(await operations.list(run.id, run.userId), []);
      const reviews = await db('voice_delegations').where({ status: 'awaiting_context' });
      assert.equal(reviews.length, 1);
      const review = JSON.parse(reviews[0].delegation);
      assert.equal(review.reviewScope, 'existing_work');
      assert.equal(review.changedCaptionMessageId, messageId);
      assert.deepEqual(review.changedCaptionGroup, paused ? [messageId, modifier.messageId] : undefined);
      const hold = (await sessions.taskControl(identity.sessionId, run.userId, operation.taskId))?.hold;
      assert(hold);
      assert.equal(hold.evidenceId, review.id);
      await assert.rejects(operations.claim(operation, proposal), VoiceContextSuspended);
      review.intakeReview = { at: Date.now(), messageId, contextRevision: 5, action: 'none', classifiedAction: 'none',
        reason: 'classified', elapsedMs: 1 };
      await sessions.setTaskHold(identity, operation.taskId, operation.taskRevision, null, hold.id, review);
      const decision = (await sessions.delegations(identity.sessionId, identity.userId)).find(item => item.id === review.id);
      assert.deepEqual(decision?.intakeReview, review.intakeReview);
      // Redispatch can reach the executor before the final review record is saved.
      const claims = await Promise.all([
        operations.claim(operation, proposal),
        operations.claim({ ...operation, id: 'replacement-operation' }, proposal)
      ]);
      assert.equal(claims.filter(Boolean).length, 1);
      assert.equal((await operations.list(run.id, run.userId)).length, 1);
      await sessions.updateDelegation(identity, { ...review, status: 'completed', requestReviewPending: false });
      assert.equal(await operations.claim(operation, proposal), false);
    });

    it('reads delegations with current ownership and state in one query', async () => {
      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ state: JSON.stringify(identity) });

      const queries: string[] = [];

      const observe = (query: { sql: string }) => {
        queries.push(query.sql);
      };

      db.on('query', observe);
      const records = await sessions.delegations(identity.sessionId, identity.userId);
      db.off('query', observe);

      assert.equal(queries.length, 1);
      assert.deepEqual(records, [{ ...record, status: 'dispatched' }]);
      assert.deepEqual(await sessions.delegations(identity.sessionId, 'foreign-owner'), []);
      assert.deepEqual(await sessions.delegations('missing-session', identity.userId), []);

      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ userId: 'new-owner' });

      assert.deepEqual(await sessions.delegations(identity.sessionId, identity.userId), []);

      const revised = {
        ...record,
        status: 'dispatched',
        revision: 2,
        taskRevision: 3
      };

      await db('voice_delegations').where({ id: record.id }).update({ delegation: JSON.stringify(revised) });

      assert.deepEqual(await sessions.delegations(identity.sessionId, 'new-owner'), [revised]);

      await db('voice_sessions').where({ sessionId: identity.sessionId }).delete();

      assert.deepEqual(await sessions.delegations(identity.sessionId, 'new-owner'), [], 'Orphaned delegations are not visible');
    });

    it('preserves absent-state and empty-delegation handling without an ownership cache', async () => {
      assert.deepEqual(await sessions.delegations(identity.sessionId, identity.userId), []);

      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ state: JSON.stringify(identity) });
      await db('voice_delegations').delete();

      assert.deepEqual(await sessions.delegations(identity.sessionId, identity.userId), []);

      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ state: 'invalid-json' });

      await assert.rejects(sessions.delegations(identity.sessionId, identity.userId), SyntaxError);
    });

    it('preserves every delegation and receipt with a large session and many tasks', async () => {
      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({
        state: JSON.stringify({ ...identity, voiceInstructions: 'Synthetic instructions '.repeat(800) }),
      });
      await db('voice_delegations').delete();

      const records: VoiceDelegationRecord[] = Array.from({ length: 64 }, (_, index) => ({
        ...record,
        id: 'delegation-' + index,
        taskId: 'task-' + index,
        runId: 'run-' + index,
        providerDelegationId: 'provider-' + index,
        status: 'dispatched',
        revision: index,
        reviewedContextRevision: index,
        approvalOffer: {
          requestId: 'approval-' + index,
          fingerprint: 'exact-' + index,
          epoch: 1,
          contextRevision: index,
          commandId: 'offer-' + index,
          accepted: index % 2 === 0,
          voiceEligible: true,
        },
      }));

      await db('voice_delegations').insert(records.map(item => ({
        id: item.id,
        sessionId: identity.sessionId,
        epoch: item.epoch,
        runId: item.runId,
        providerDelegationId: item.providerDelegationId,
        status: item.status,
        revision: item.revision,
        delegation: JSON.stringify(item),
      })));

      const actual = await sessions.delegations(identity.sessionId, identity.userId);

      const byId = (a: VoiceDelegationRecord, b: VoiceDelegationRecord) => a.id.localeCompare(b.id);

      assert.deepEqual(actual.sort(byId), records.sort(byId));

      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ userId: 'new-owner' });

      assert.deepEqual(await sessions.delegations(identity.sessionId, identity.userId), []);
      assert.deepEqual((await sessions.delegations(identity.sessionId, 'new-owner')).sort(byId), records);
    });

    const offer = {
      requestId: 'request',
      fingerprint: 'exact-arguments',
      epoch: 1,
      contextRevision: 3,
      commandId: 'approval-readback',
      accepted: false,
      voiceEligible: true
    };

    const saved = async () => JSON.parse((await db('voice_delegations').where({ id: record.id }).first()).delegation) as VoiceDelegationRecord;

    it('persists a terminal conversational clarification without a pending projection, task or dispatch', async () => {
      const review: VoiceDelegationRecord = {
        ...record,
        id: 'intake',
        taskId: 'unaccepted',
        runId: 'reserved-but-unused',
        status: 'awaiting_context',

        reviewScope: 'delegated_request',
        runAdmitted: false
      };

      await sessions.claimDelegation(identity, review);

      review.status = 'completed';
      review.requestReviewPending = false;
      review.resultDelivered = false;
      review.intakeClarification = { text: 'Which state?' };
      review.delivery = { state: 'sent', epoch: 1, commandId: 'clarification:intake' };
      review.consumedSpans = [
        {
          entryId: 'speech',
          start: 0,
          characters: 21,
          prefixHash: 'captured'
        }
      ];

      await sessions.updateDelegation(identity, review);

      const row = await db('voice_delegations').where({ id: review.id }).first();
      const stored = JSON.parse(row.delegation);

      assert.equal('requestIntakePolicyVersion' in stored, false);
      assert.equal(row.requestState, null);
      assert.deepEqual(stored.intakeClarification, review.intakeClarification);
      assert.deepEqual(stored.consumedSpans, review.consumedSpans);
      assert.equal((await db('voice_task_dispatches').where({ delegationId: review.id })).length, 0);
      assert.equal((await db('voice_task_controls').where({ taskId: 'unaccepted' })).length, 0);
    });

    async function pendingRequest() {
      const request: VoiceDelegationRecord = {
        ...record,

        status: 'completed',
        runAdmitted: false,
        requestReviewPending: false,
        requestContext: {
          id: record.id,
          revision: 1,
          state: 'awaiting_clarification' as const,
          summary: 'Weather for Monroe',
          question: { id: 'question', text: 'Which state?' },
          lastReviewedInputRevision: 1,
          evidence: [
            {
              id: record.id,
              messageId: 'input',
              contextRevision: 1,
              text: 'Weather for Monroe',
              mediaIds: []
            }
          ]
        }
      };

      await sessions.updateDelegation(identity, request);

      return request;
    }

    const requestIdentity = { ...identity };

    const commandRecord = (kind: 'clarification' | 'cancel' = 'clarification'): VoiceDelegationRecord => ({
      ...record,
      id: 'command',
      runId: 'reserved-command',
      providerDelegationId: 'gaia-request:command',
      status: 'awaiting_context',

      requestCommand: {
        commandId: 'command',
        kind,
        expectedRevision: 1,
        ...(kind === 'clarification' ? { questionId: 'question', text: 'Michigan' } : {}),
        outcome: {
          id: record.id,
          revision: 1,
          state: 'collecting',
          summary: ''
        }
      }
    });

    for (const conflict of ['none', 'review', 'source', 'replacedSource', 'duplicateMedia'] as const)
      it(`commits retained source resolution with the decision claim atomically (${conflict})`, async () => {
        const request = await pendingRequest();

        if (conflict === 'replacedSource') {
          request.requestContext!.evidence[0].spans = [
            {
              entryId: 'source-caption',
              start: 0,
              text: 'I approve',
              prefixHash: createHash('sha256').update('').digest('hex')
            }
          ];

          await sessions.updateDelegation(requestIdentity, request);
          await db.schema.createTable('voice_entry_projections', table => {
            table.string('sessionId');
            table.string('id');
            table.text('entry');
          });
          await db('voice_entry_projections').insert({
            sessionId: 'session',
            id: 'source-caption',
            entry: JSON.stringify({ id: 'source-caption', text: 'I do not approve' })
          });
        }

        const review: VoiceDelegationRecord = {
          ...record,
          id: 'review',
          taskId: 'unused',
          runId: 'unused',
          status: 'awaiting_context',

          providerDelegationId: 'review',
          revision: 0
        };

        await sessions.claimDelegation(requestIdentity, review);

        if (conflict === 'review')
          await sessions.updateDelegation(requestIdentity, structuredClone(review));

        if (conflict === 'source') {
          request.requestContext!.revision++;

          await sessions.updateDelegation(requestIdentity, request);
        }

        review.status = 'completed';
        review.resultDelivered = true;
        review.consumedSpans = [
          {
            entryId: 'caption',
            start: 1,
            characters: 8,
            prefixHash: 'reviewed-suffix'
          }
        ];
        review.approvalDecision = {
          requestId: 'approval',
          runId: 'actual-task-run',
          fingerprint: 'unchanged-args',
          action: 'approve',
          messageId: 'input',
          contextRevision: 2,
          epoch: 1,
          state: 'sent'
        };
        review.requestSourceResolution = {
          requestId: request.id,
          expectedRevision: 1,
          earliestContextRevision: 1,
          supportingEvidenceIds: [request.id, review.id],
          mediaIds: conflict === 'duplicateMedia' ? ['A', 'b', 'b'] : ['A', 'b'],
          evidence: {
            id: review.id,
            messageId: 'input',
            contextRevision: 2,
            text: ' approve',
            mediaIds: ['b', 'A']
          }
        };

        if (conflict === 'none')
          await sessions.updateDelegation(requestIdentity, review);
        else
          await assert.rejects(sessions.updateDelegation(requestIdentity, review));

        const root = await saved();
        const storedReview = JSON.parse((await db('voice_delegations').where({ id: review.id }).first()).delegation);

        assert.equal(root.requestContext!.state, conflict === 'none' ? 'resolved' : 'awaiting_clarification');
        assert.equal(storedReview.approvalDecision?.state, conflict === 'none' ? 'sent' : undefined);
        assert.equal(storedReview.requestSourceResolution?.applied, conflict === 'none' ? true : undefined);
        assert.deepEqual(storedReview.consumedSpans, conflict === 'none' ? review.consumedSpans : undefined);
        assert.equal((await db('voice_task_dispatches')).length, 0, 'Resolving evidence does not dispatch a Run');
      });
    for (const change of ['none', 'cancelled', 'revision', 'unrelated'] as const)
      it(`fences delegated continuation admission with current task authority (${change})`, async () => {
        const root = {
          ...record,
          status: 'completed' as const,
          runAdmitted: true,
          reviewScope: 'delegated_request' as const
        };

        await sessions.updateDelegation(identity, root);

        const review: VoiceDelegationRecord = {
          ...record,
          id: 'extension',
          taskId: 'extension-task',
          runId: 'extension-run',
          providerDelegationId: 'gaia-continuation:extension',
          status: 'awaiting_context',

          continuation: {
            delegationId: root.id,
            entryId: 'caption',
            messageId: 'input',
            epoch: 1,
            characters: 10,
            prefixHash: 'source',
            taskRevision: 1
          },
          reviewScope: 'delegated_continuation',

          runAdmitted: false,
          requestContext: {
            id: 'extension',
            revision: 1,
            state: 'collecting',
            summary: 'Use discovered device',
            evidence: [],
            lastReviewedInputRevision: 1
          }
        };

        await sessions.claimDelegation(requestIdentity, review);

        review.status = 'claimed';
        review.acceptedInput = 'Turn on discovered lamp';
        review.requestContext = {
          ...review.requestContext!,
          state: 'accepted_for_dispatch',
          followUpTaskId: change === 'unrelated' ? 'another-task' : 'task'
        };

        if (change === 'cancelled' || change === 'revision') {
          const row = await db('voice_task_controls').where({ taskId: 'task' }).first();
          const control = JSON.parse(row.state);

          await db('voice_task_controls').where({ taskId: 'task' }).update({
            state: JSON.stringify({
              ...control,
              ...(change === 'cancelled' ? { state: 'cancelled' } : { taskRevision: 2 })
            })
          });
        }

        if (change === 'none')
          await sessions.applyRequestReview(requestIdentity, review, review);
        else
          await assert.rejects(sessions.applyRequestReview(requestIdentity, review, review));

        assert.equal((await db('voice_task_dispatches').where({ delegationId: review.id })).length, change === 'none' ? 1 : 0);
        assert.equal((await db('voice_task_controls').where({ taskId: 'extension-task' })).length, change === 'none' ? 1 : 0);

        const stored = JSON.parse((await db('voice_delegations').where({ id: review.id }).first()).delegation);

        assert.deepEqual(stored.continuation, review.continuation, 'Continuation source survives durable round trip');
        if (change === 'none') {
          Object.assign(review, { status: 'completed', runAdmitted: true,
            delivery: { epoch: 1, commandId: 'result:extension:1', state: 'accepted' } });
          await sessions.updateDelegation(identity, review);
          const next: VoiceDelegationRecord = { ...review, revision: 0, id: 'second-edit', taskId: 'second-task',
            runId: 'second-run', providerDelegationId: 'gaia-continuation:second-edit', runAdmitted: false,
            status: 'awaiting_context', delivery: undefined,
            continuation: { ...review.continuation!, delegationId: review.id, readbackEntryId: 'new-caption', taskRevision: 1 },
            requestContext: { ...review.requestContext!, id: 'second-edit', followUpTaskId: review.taskId } };
          await sessions.claimDelegation(requestIdentity, next);
          next.status = 'claimed';
          await sessions.applyRequestReview(requestIdentity, next, next);
          assert.equal((await db('voice_task_dispatches').where({ delegationId: next.id })).length, 1);
        }
      });

    it('atomically persists request evidence, consumed spans and a single reserved dispatch after clarification', async () => {
      const request = await pendingRequest();
      const review: VoiceDelegationRecord = {
        ...record,
        id: 'review',
        taskId: 'unused',
        runId: 'unused',
        status: 'awaiting_context',

        providerDelegationId: 'review',
        revision: 0
      };

      await sessions.claimDelegation(requestIdentity, review);

      request.requestContext = {
        ...request.requestContext!,
        revision: 2,
        state: 'accepted_for_dispatch',
        instruction: 'Weather for Monroe, Michigan'
      };
      request.status = 'claimed';
      request.acceptedInput = request.requestContext.instruction;
      review.status = 'completed';
      review.requestId = request.id;

      review.reviewScope = 'delegated_request';
      review.consumedForIntake = true;
      review.admissionEvidence = [{ entryId: 'caption', characters: 28, prefixHash: 'captured-source' }];
      review.consumedSpans = [
        {
          entryId: 'caption',
          start: 20,
          characters: 8,
          prefixHash: 'source-hash'
        }
      ];

      const other = { ...record, id: 'other', providerDelegationId: 'other-handoff', runId: 'other-run', status: 'dispatched' as const };
      await sessions.claimDelegation(requestIdentity, other);
      await sessions.applyRequestReviewAndAdvance(requestIdentity, review, request, 2);

      const otherRow = await db('voice_delegations').where({ id: other.id }).first();
      assert.equal(JSON.parse(otherRow.delegation).reviewedContextRevision, 2);
      assert.equal((await saved()).acceptedInput, 'Weather for Monroe, Michigan');
      assert.equal((await db('voice_task_dispatches').where({ delegationId: request.id })).length, 1);
      assert.equal((await db('voice_delegations').where({ id: request.id }).first()).requestState, 'accepted_for_dispatch');

      const storedReview = JSON.parse((await db('voice_delegations').where({ id: review.id }).first()).delegation);

      assert.deepEqual(storedReview.consumedSpans, review.consumedSpans);
      assert.equal('requestIntakePolicyVersion' in storedReview, false);
      assert.equal(storedReview.reviewScope, 'delegated_request');
      assert.equal(storedReview.consumedForIntake, true);
      assert.deepEqual(storedReview.admissionEvidence, review.admissionEvidence);
    });

    it('rejects a joint decision if the session advanced before request acceptance', async () => {
      const request = await pendingRequest();
      request.status = 'claimed';
      request.requestContext = { ...request.requestContext!, state: 'accepted_for_dispatch' };
      await db('voice_sessions').where({ sessionId: request.sessionId }).update({ state: JSON.stringify({ contextRevision: 4 }) });
      request.firstToolProposal = { runId: request.runId, messageId: 'caption', contextRevision: 3,
        name: 'lookup', arguments: '{}', schemaHash: 'schema', sourceHash: 'source', contextHash: 'context' };

      await assert.rejects(sessions.applyRequestReview(requestIdentity, request, request), VoiceStateConflictError);
      assert.equal((await saved()).requestContext!.state, 'awaiting_clarification');
      assert.equal((await db('voice_task_dispatches').where({ delegationId: request.id })).length, 0);
    });

    it('rolls back request acceptance when consumption CAS fails', async () => {
      const request = await pendingRequest();
      const review = { ...commandRecord(), requestId: request.id };

      await sessions.claimDelegation(requestIdentity, review);
      await sessions.updateDelegation(requestIdentity, structuredClone(review));

      request.status = 'claimed';
      request.acceptedInput = 'Weather for Monroe, Michigan';
      request.requestContext = { ...request.requestContext!, state: 'accepted_for_dispatch' };

      await assert.rejects(sessions.applyRequestReview(requestIdentity, review, request));
      assert.equal((await saved()).requestContext!.state, 'awaiting_clarification');
      assert.equal((await db('voice_task_dispatches').where({ delegationId: request.id })).length, 0);
    });

    it('records one addressed answer across retries and fences stale questions before any model or Run', async () => {
      await pendingRequest();

      const outcomes = await Promise.all([
        sessions.commitRequestCommand(requestIdentity, record.id, commandRecord()),
        sessions.commitRequestCommand(requestIdentity, record.id, commandRecord())
      ]);

      assert.deepEqual(outcomes[0], outcomes[1]);
      assert.equal(outcomes[0].requestAnswerTarget!.expectedRevision, 2);
      assert.equal((await db('voice_delegations').where({ id: 'command' })).length, 1);

      const conflict = commandRecord();
      conflict.id = 'different';
      conflict.requestCommand!.commandId = 'different';

      await assert.rejects(sessions.commitRequestCommand(requestIdentity, record.id, conflict), /request changed/);
      assert.equal((await saved()).requestContext!.revision, 2);
    });

    it('uses the currently fenced session row once when committing a review', async () => {
      const request = await pendingRequest();
      request.status = 'claimed';
      request.acceptedInput = 'Weather for Monroe, Michigan';
      request.requestContext!.state = 'accepted_for_dispatch';
      request.requestContext!.revision++;
      let sessionReads = 0;

      const observe = ({ sql }: { sql: string }) => {
        if (/^select/i.test(sql) && /\bvoice_sessions\b/.test(sql))
          sessionReads++;
      };

      db.on('query', observe);

      try {
        await sessions.applyRequestReview(requestIdentity, request, request);
      }
      finally {
        db.off('query', observe);
      }

      assert.equal(sessionReads, 1);
      assert.equal((await db('voice_task_dispatches')).length, 1);
      await assert.rejects(sessions.applyRequestReview({ ...requestIdentity, generation: 2 }, request, request));
      await assert.rejects(sessions.applyRequestReview({ ...requestIdentity, userId: 'foreign' }, request, request));
    });

    it('allows an addressed answer after End Call', async () => {
      const request = await pendingRequest();

      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ status: 'closed' });

      const answer = await sessions.commitRequestCommand(requestIdentity, record.id, commandRecord());
      const current = await saved();
      current.status = 'claimed';
      current.acceptedInput = 'Weather for Monroe, Michigan';
      current.requestContext!.state = 'accepted_for_dispatch';
      answer.status = 'completed';

      await sessions.applyRequestReview(requestIdentity, answer, current);

      assert.equal((await db('voice_task_dispatches').where({ delegationId: request.id })).length, 1);
    });

    it('cancels an unresolved request atomically and an old review cannot restore it', async () => {
      const captured = await pendingRequest();

      await sessions.commitRequestCommand(requestIdentity, record.id, commandRecord('cancel'));

      captured.status = 'claimed';
      captured.requestContext!.state = 'accepted_for_dispatch';

      await assert.rejects(sessions.applyRequestReview(requestIdentity, captured, captured));
      assert.equal((await saved()).requestContext!.state, 'cancelled');
      assert.equal((await db('voice_task_dispatches').where({ delegationId: record.id })).length, 0);
    });

    it('does not accept captured speech after End Call wins the session ordering', async () => {
      const request = await pendingRequest();

      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ status: 'closed' });

      request.status = 'claimed';
      request.acceptedInput = 'Weather for Monroe, Michigan';
      request.requestContext!.state = 'accepted_for_dispatch';
      request.requestContext!.revision++;

      await assert.rejects(sessions.applyRequestReview(requestIdentity, request, request));
      assert.equal((await saved()).requestContext!.state, 'awaiting_clarification');
      assert.equal((await db('voice_task_dispatches')).length, 0);
    });

    it('rejects a transcription replacement that committed after the model captured its evidence', async () => {
      const request = await pendingRequest();

      await db.schema.createTable('voice_entry_projections', table => {
        table.string('id');
        table.string('sessionId');
        table.text('entry');
      });
      await db('voice_entry_projections').insert({
        id: 'caption',
        sessionId: identity.sessionId,
        entry: JSON.stringify({ id: 'caption', text: 'Get weather for Detroit' })
      });

      request.status = 'claimed';
      request.acceptedInput = 'Weather for Monroe, Michigan';
      request.requestContext!.state = 'accepted_for_dispatch';
      request.requestContext!.revision++;
      request.requestContext!.evidence = [
        {
          id: request.id,
          messageId: 'message',
          contextRevision: 1,
          mediaIds: [],
          text: 'Get weather for Monroe',
          spans: [
            {
              entryId: 'caption',
              start: 0,
              text: 'Get weather for Monroe',
              prefixHash: createHash('sha256').update('').digest('hex')
            }
          ]
        }
      ];
      request.requestContext!.supportingEvidenceIds = [request.id];

      await assert.rejects(sessions.applyRequestReview(requestIdentity, request, request));
      assert.equal((await saved()).requestContext!.state, 'awaiting_clarification');
      assert.equal((await db('voice_task_dispatches')).length, 0);
    });

    it('claims one image receipt across concurrent attempts and retains its acknowledgment across semantic updates', async () => {
      const captured = await saved();
      captured.triggerMessageId = 'image-message';

      await sessions.updateDelegation(identity, captured);

      const receipt = {
        messageId: 'image-message',
        commandId: 'image-receipt:image-message',
        epoch: 1,
        acceptedAt: 100,
        attemptedAt: 110
      };

      assert.deepEqual((await Promise.all([
        sessions.claimImageReceipt(identity, record.id, receipt),
        sessions.claimImageReceipt(identity, record.id, receipt)
      ])).sort(), [false, true]);

      await Promise.all([sessions.acknowledgeDelegation(identity, receipt.commandId), sessions.advanceDelegationReview(identity, 97)]);

      captured.status = 'completed';

      await sessions.updateDelegation(identity, captured);

      const current = await saved();

      assert.equal(current.imageReceipt?.messageId, receipt.messageId);

      assert(current.imageReceipt?.acknowledgedAt);

      assert.equal(current.reviewedContextRevision, 97);
      assert.equal(current.status, 'completed');

      await sessions.acknowledgeDelegation(identity, receipt.commandId);

      assert.deepEqual(await saved(), current);
    });

    it('does not replay an image receipt on a new epoch or acknowledge it from that epoch', async () => {
      const captured = await saved();
      captured.triggerMessageId = 'image-message';

      await sessions.updateDelegation(identity, captured);

      const receipt = {
        messageId: 'image-message',
        commandId: 'image-receipt:image-message',
        epoch: 1,
        acceptedAt: 100,
        attemptedAt: 110
      };

      assert.equal(await sessions.claimImageReceipt(identity, record.id, receipt), true);

      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ epoch: 2, generation: 2 });

      const replacement = { ...identity, epoch: 2, generation: 2 };

      assert.equal(await sessions.claimImageReceipt(replacement, record.id, { ...receipt, epoch: 2 }), false);

      await sessions.acknowledgeDelegation(replacement, receipt.commandId);

      assert.equal((await saved()).imageReceipt?.acknowledgedAt, undefined);
    });

    it('merges approval receipt and review progress in either transaction order without losing either', async () => {
      assert.equal(await sessions.claimApprovalOffer(identity, record, offer), true);

      await Promise.all([
        sessions.acknowledgeDelegation(identity, offer.commandId),
        sessions.advanceDelegationReview(identity, 97),
        sessions.claimApprovalOffer(identity, record, offer),
      ]);

      const current = await saved();

      assert.equal(current.approvalOffer?.accepted, true);
      assert.equal(current.reviewedContextRevision, 97);
      assert.equal(current.approvalOffer?.fingerprint, offer.fingerprint);
      assert.equal(current.status, 'dispatched');
      assert.equal(current.runId, 'run');
      assert.equal((await sessions.taskControl('session', 'owner', 'task'))?.taskRevision, 1);
    });

    it('keeps approval and result receipts idempotent and review progress monotonic', async () => {
      await sessions.claimApprovalOffer(identity, record, offer);
      await sessions.acknowledgeDelegation(identity, offer.commandId);
      await sessions.advanceDelegationReview(identity, 97);

      const current = await saved();

      await sessions.acknowledgeDelegation(identity, offer.commandId);
      await sessions.advanceDelegationReview(identity, 40);

      assert.deepEqual(await saved(), current);

      current.delivery = { state: 'sent', epoch: 1, commandId: 'verified-result' };

      await sessions.updateDelegation(identity, current);
      await Promise.all([sessions.acknowledgeDelegation(identity, 'verified-result'), sessions.advanceDelegationReview(identity, 101)]);

      const delivered = await saved();

      assert.equal(delivered.resultDelivered, true);
      assert.equal(delivered.delivery?.state, 'accepted');
      assert.equal(delivered.approvalOffer?.accepted, true);
      assert.equal(delivered.reviewedContextRevision, 101);

      await sessions.acknowledgeDelegation(identity, 'verified-result');

      assert.deepEqual(await saved(), delivered);
    });

    it('retains receipt and review progress when a previously captured semantic update completes', async () => {
      await sessions.claimApprovalOffer(identity, record, offer);

      const captured = await saved();

      await sessions.acknowledgeDelegation(identity, offer.commandId);
      await sessions.advanceDelegationReview(identity, 97);

      captured.status = 'completed';

      await sessions.updateDelegation(identity, captured);

      const current = await saved();

      assert.equal(current.approvalOffer?.accepted, true);
      assert.equal(current.reviewedContextRevision, 97);
      assert.equal(current.status, 'completed');
    });

    it('claims only one concurrent approval announcement and preserves a newer offer from a stale receipt', async () => {
      const results = await Promise.all([sessions.claimApprovalOffer(identity, record, offer), sessions.claimApprovalOffer(identity, record, offer)]);

      assert.equal(results.filter(Boolean).length, 1);

      const replacement = {
        ...offer,
        requestId: 'replacement',
        fingerprint: 'new-arguments',
        commandId: 'new-readback'
      };

      assert.equal(await sessions.claimApprovalOffer(identity, record, replacement), true);

      await sessions.acknowledgeDelegation(identity, offer.commandId);

      assert.equal((await saved()).approvalOffer?.accepted, false);

      await sessions.acknowledgeDelegation(identity, replacement.commandId);

      assert.equal((await saved()).approvalOffer?.accepted, true);
    });

    it('does not let metadata writes bypass ownership, task versions or a pending hold', async () => {
      await sessions.claimApprovalOffer(identity, record, offer);
      await sessions.setTaskHold(identity, 'task', 1, { id: 'hold', evidenceId: 'source', question: 'Which city?' });
      await sessions.acknowledgeDelegation(identity, offer.commandId);
      await sessions.advanceDelegationReview(identity, 97);

      await assert.rejects(operations.claim(operation), VoiceContextSuspended);

      const wrongGeneration = { ...identity, generation: 2 };

      await assert.rejects(sessions.acknowledgeDelegation(wrongGeneration, offer.commandId));
      await assert.rejects(sessions.advanceDelegationReview(wrongGeneration, 101));
      await assert.rejects(sessions.claimApprovalOffer(wrongGeneration, record, offer));
      assert.equal(
        await sessions.claimApprovalOffer(identity, { ...record, taskRevision: 2 }, { ...offer, fingerprint: 'changed' }),
        false
      );

      const semantic = await saved();

      await sessions.updateDelegation(identity, { ...semantic, acceptedInput: 'Captured current request' });

      await assert.rejects(sessions.updateDelegation(identity, semantic), /Obsolete voice task revision/);
    });

    it('does not acknowledge an old call epoch or announce work cancelled before the offer claim', async () => {
      const current = await saved();
      current.approvalOffer = { ...offer, epoch: 0 };

      await sessions.updateDelegation(identity, current);
      await sessions.acknowledgeDelegation(identity, offer.commandId);

      assert.equal((await saved()).approvalOffer?.accepted, false);

      await sessions.cancelTaskRun('session', 'owner', 'task', 'run');

      assert.equal(await sessions.claimApprovalOffer(identity, record, offer), false);
    });

    it('admits a result only for the current unheld task and retains it until clarification clears', async () => {
      const result = {
        ...record,
        status: 'completed' as const,
        delivery: { state: 'sent' as const, epoch: 1, commandId: 'result' }
      };

      await sessions.setTaskHold(identity, 'task', 1, { id: 'hold', evidenceId: 'evidence', question: 'Which city?' });

      await assert.rejects(sessions.updateDelegation(identity, result, { requireCurrentTask: true }), /Obsolete voice task revision/);
      assert.equal(JSON.parse((await db('voice_delegations').first()).delegation).delivery, undefined);

      await sessions.setTaskHold(identity, 'task', 1, null, 'hold');
      await sessions.updateDelegation(identity, result, { requireCurrentTask: true });

      assert.equal(JSON.parse((await db('voice_delegations').first()).delegation).delivery.commandId, 'result');

      await sessions.cancelTaskRun('session', 'owner', 'task', 'run');

      await assert.rejects(sessions.updateDelegation(identity, result, { requireCurrentTask: true }), /Obsolete voice task revision/);
    });

    it('does not announce an old result after correction wins the task authority ordering', async () => {
      await db.transaction(trx => synchronizeVoiceTask(trx, identity, {
        ...record,
        id: 'correction',
        runId: 'new-run',
        status: 'awaiting_context',
        transition: {
          action: 'correct',
          taskId: 'task',
          taskRevision: 2,
          previousDelegationId: record.id,
          previousRunId: 'run',
          reconcilesRunIds: ['run']
        }
      }));

      await assert.rejects(
        sessions.updateDelegation(identity, { ...record, status: 'completed' }, { requireCurrentTask: true }),
        /Obsolete voice task revision/
      );
    });

    it('allows one review owner and fences a superseded reviewer from holding a task', async () => {
      const now = Date.now();

      assert.equal(await sessions.leaseReview(identity, 'first', now), true);
      assert.equal(await sessions.leaseReview(identity, 'second', now), false);
      assert.equal(await sessions.leaseReview(identity, 'second', now + 30_001), true);
      await assert.rejects(sessions.setTaskHold({ ...identity, reviewLeaseOwner: 'first' }, 'task', 1,
        { id: 'stale', evidenceId: 'stale', question: 'Stale?' }));

      await sessions.releaseReview('session', 'first');

      assert.equal(await sessions.leaseReview(identity, 'third', now + 30_002), false);
    });

    it('renews only existing live ownership and never recreates a released review lease', async () => {
      const now = Date.now();

      assert.equal(await sessions.leaseReview(identity, 'first', now), true);
      assert.equal(await sessions.renewReview(identity, 'first', now + 7500), true);
      assert.equal(Number((await db('voice_review_leases').first()).expiresAt), now + 37500);

      await sessions.releaseReview('session', 'first');

      assert.equal(await sessions.renewReview(identity, 'first', now + 8000), false);
      assert.equal((await db('voice_review_leases')).length, 0);
      assert.equal(await sessions.leaseReview(identity, 'next', now + 8000), true, 'fresh input needs no expiry wait');
    });

    it('cannot renew expired ownership or overwrite its replacement', async () => {
      const now = Date.now();

      assert.equal(await sessions.leaseReview(identity, 'first', now), true);
      assert.equal(await sessions.renewReview(identity, 'first', now + 30000), false);
      assert.equal(await sessions.leaseReview(identity, 'replacement', now + 30000), true);
      assert.equal(await sessions.renewReview(identity, 'first', now + 30001), false);

      await sessions.releaseReview('session', 'first');

      assert.equal((await db('voice_review_leases').first()).owner, 'replacement');
      assert.equal(await sessions.renewReview(identity, 'replacement', now + 30001), true);
    });

    it('fences renewal after the voice owner generation changes', async () => {
      const now = Date.now();

      assert.equal(await sessions.leaseReview(identity, 'first', now), true);

      await db('voice_sessions').where({ sessionId: identity.sessionId }).update({ epoch: 2, generation: 2 });

      const replacement = { ...identity, epoch: 2, generation: 2 };

      assert.equal(await sessions.leaseReview(replacement, 'replacement', now + 1000), true);
      await assert.rejects(sessions.renewReview(identity, 'first', now + 1001));

      await sessions.releaseReview('session', 'first');

      assert.equal((await db('voice_review_leases').first()).owner, 'replacement');
      assert.equal(await sessions.renewReview(replacement, 'replacement', now + 1002), true);
    });

    if (client === 'pg')
      it('orders a cancellation and operation admission on the same database row', async () => {
        const results = await Promise.allSettled([
          sessions.cancelTaskRun('session', 'owner', 'task', 'run'),
          operations.claim(operation),
        ]);

        assert.equal(results[0].status, 'fulfilled');

        const admitted = results[1].status === 'fulfilled' && results[1].value;

        assert.equal((await operations.list('run', 'owner')).length, admitted ? 1 : 0);
        assert.equal((await sessions.taskControl('session', 'owner', 'task'))?.state, 'cancelled');
        await assert.rejects(operations.claim({ ...operation, id: 'later', providerCallId: 'later' }));
      });

    it('blocks admission while held and admits the same call once after exact hold resolution', async () => {
      await sessions.setTaskHold(identity, 'task', 1, { id: 'hold', evidenceId: 'evidence', question: 'Which city?' });

      await assert.rejects(operations.claim(operation), VoiceContextSuspended);
      assert.equal((await operations.list('run', 'owner')).length, 0);
      await assert.rejects(sessions.setTaskHold(identity, 'task', 1, null, 'wrong-hold'));

      await sessions.setTaskHold(identity, 'task', 1, null, 'hold');

      assert.equal(await operations.claim(operation), true);
      assert.equal(await operations.claim({ ...operation, id: 'duplicate' }), false);
    });

    it('rejects old arguments after a correction wins admission ordering', async () => {
      await db.transaction(trx => synchronizeVoiceTask(trx, identity, {
        ...record,
        id: 'correction',
        runId: 'new-run',
        status: 'awaiting_context',
        transition: {
          action: 'correct',
          taskId: 'task',
          taskRevision: 2,
          previousDelegationId: record.id,
          previousRunId: 'run',
          reconcilesRunIds: ['run']
        }
      }));

      await assert.rejects(operations.claim(operation), /task has changed/);
    });

    it('retains a previously admitted operation when a later hold arrives', async () => {
      assert.equal(await operations.claim(operation), true);

      await sessions.setTaskHold(identity, 'task', 1, { id: 'hold', evidenceId: 'evidence', question: 'Which city?' });

      assert.equal((await operations.list('run', 'owner'))[0].state, 'started');
    });

    it('does not clear a different clarification or cancel a replacement Run', async () => {
      for (const id of ['first', 'second'])
        await sessions.setTaskHold(identity, 'task', 1, { id, evidenceId: id, question: id });

      await sessions.setTaskHold(identity, 'task', 1, null, 'first');

      await assert.rejects(operations.claim(operation), VoiceContextSuspended);

      await sessions.cancelTaskRun('session', 'owner', 'task', 'older-run');

      assert.equal((await sessions.taskControl('session', 'owner', 'task'))?.state, 'active');

      await sessions.cancelTaskRun('session', 'owner', 'task', 'run');

      await assert.rejects(operations.claim(operation), /task has changed/);
    });

    it('keeps unrelated tasks independent and rejects other owners', async () => {
      await db.transaction(trx => synchronizeVoiceTask(trx, identity, { ...record, taskId: 'calculator', runId: 'calculator-run' }));
      await sessions.setTaskHold(identity, 'calculator', 1, { id: 'hold', evidenceId: 'evidence', question: 'Which numbers?' });

      assert.equal(await operations.claim(operation), true);
      await assert.rejects(operations.claim({ ...operation, id: 'other', userId: 'intruder' }));
    });
  });

