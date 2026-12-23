import { up as controlsUp, down as controlsDown } from '../migrations/realtime/20260913000100_add_voice_task_control.js';
import { expect } from 'chai';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { up as realtime } from '../migrations/realtime/20260516000100_create_realtime_tables.js';
import { up as voiceUp, down as voiceDown } from '../migrations/realtime/20260910000100_add_live_voice_state.js';
import { up as dispatchUp, down as dispatchDown } from '../migrations/realtime/20260911000100_add_voice_dispatch_outbox.js';
import { up as deletionUp, down as deletionDown } from '../migrations/realtime/20260911000200_add_voice_deletion_markers.js';
import { up as operationsUp, down as operationsDown } from '../migrations/realtime/20260911000300_add_voice_tool_operations.js';
import { KnexVoiceToolOperationRepository } from '../../../repositories/voice/KnexVoiceToolOperationRepository.js';
import { KnexVoiceTaskDispatchRepository } from '../../../repositories/voice/KnexVoiceTaskDispatchRepository.js';
import type { MediaAdmission } from '../../../../services/voice/media/VoiceMediaWorkerSession.js';
import { KnexVoiceMediaLease } from '../../../repositories/voice/KnexVoiceMediaLease.js';
import { KnexVoiceSessionRepository } from '../../../repositories/voice/KnexVoiceSessionRepository.js';
import { KnexVoiceClipRepository, voiceClipJobId } from '../../../repositories/voice/KnexVoiceClipRepository.js';
import type { VoiceTranscriptEntry } from '../../../../../domain/models/voice/VoiceSession.js';
import type { VoiceMessageClip } from '../../../../../domain/models/voice/VoiceMessageClip.js';
import { KnexMediaReferenceRecorder } from '../../../repositories/media/KnexMediaReferenceRecorder.js';
import type { VoiceSessionRecord, VoiceDelegationRecord } from '../../../../../domain/models/voice/VoiceSession.js';
import { up as users } from '../../../../../../modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as media } from '../migrations/media/20250623010922_create_media_table.js';
import { up as references } from '../migrations/media/20260809000100_create_media_references_table.js';
import { up as imageEdits } from '../migrations/media/20260907000100_add_image_edit_operations.js';
import { up as clipsUp, down as clipsDown } from '../migrations/realtime/20260911000500_add_voice_media_clips.js';
import { up as recoveryUp, down as recoveryDown } from '../migrations/realtime/20260911000600_add_voice_clip_recovery.js';
import { up as requestsUp, down as requestsDown } from '../migrations/realtime/20260914000100_add_voice_request_context.js';

// Model a committed competing write after the real SELECT but before the real CAS.
// SQLite serializes external writers; this deterministic seam exercises the SQL predicate.
function afterVoiceSessionRead(db: Knex, interleave: (trx: Knex.Transaction) => Promise<void>): Knex {
  let applied = false;

  return new Proxy(db, {
    get(target, property, receiver) {
      if (property !== 'transaction')
        return Reflect.get(target, property, receiver);

      return <T>(callback: (trx: Knex.Transaction) => Promise<T>) => target.transaction(async trx => {
        const observed = new Proxy(trx, {
          apply(target, thisArg, args) {
            const builder = Reflect.apply(target, thisArg, args) as Knex.QueryBuilder;

            if (args[0] === 'voice_sessions') {
              const first = builder.first.bind(builder);

              builder.first = (async (...columns: string[]) => {
                const found: unknown = await first(...columns);

                if (found && !applied) {
                  applied = true;
                  await interleave(trx);
                }

                return found;
              }) as typeof builder.first;
            }

            return builder;
          }
        });

        return callback(observed);
      });
    }
  });
}

const postgresPort = Number(process.env.GAIA_VOICE_TEST_PG_PORT ?? 0);

async function up(db: Knex) {
  await voiceUp(db);
  await dispatchUp(db);
  await deletionUp(db);
  await operationsUp(db);
  await clipsUp(db);
  await recoveryUp(db);
  await controlsUp(db);
  await requestsUp(db);
}

async function down(db: Knex) {
  await requestsDown(db);
  await controlsDown(db);
  await recoveryDown(db);
  await clipsDown(db);
  await operationsDown(db);
  await deletionDown(db);
  await dispatchDown(db);
  await voiceDown(db);
}

for (const dialect of ['sqlite', ...(postgresPort ? ['postgres'] : [])])
  describe(`Durable voice sessions (${dialect})`, () => {
    let db: Knex;
    let schema: string | undefined;
    let repository: KnexVoiceSessionRepository;

    const record = (): VoiceSessionRecord => ({
      sessionId: 'session',
      conversationId: 'conversation',
      userId: 'owner',
      epoch: 1,
      generation: 1,
      ownerId: 'instance',
      modelId: 'openai:gpt-live-1.1',
      voice: 'marin',
      status: 'active',
      contextRevision: 0,
      recordingStatus: 'off',
      usageComplete: false,
      startedAt: 1,
      updatedAt: 1,
      leaseExpiresAt: 100
    });

    beforeEach(async () => {
      if (dialect === 'postgres') {
        schema = `gaia_voice_test_${randomUUID().replaceAll('-', '')}`;
        // Only the explicitly selected disposable loopback test database is eligible.
        db = createKnex({
          client: 'pg',
          connection: {
            host: '127.0.0.1',
            port: postgresPort,
            database: 'gaia_voice_acceptance',
            user: 'postgres',
            password: 'disposable_voice_test'
          },
          searchPath: [schema],
          pool: { min: 0, max: 4 }
        });

        await db.raw('CREATE SCHEMA ??', [schema]);
      } else {
        db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

        await db.raw('PRAGMA foreign_keys=ON');
      }

      await db.schema.createTable('run_approval_checkpoints', table => {
        table.string('id').primary();
        table.string('approvalRequestId').notNullable();
      });
      await db.schema.createTable('messages', table => {
        table.uuid('id').primary();
        table.string('conversationId');
        table.string('realtimeSessionId');
        table.string('realtimeEntryId');
        table.bigInteger('sequence');
      });
      await db.schema.createTable('conversations', table => {
        table.string('id').primary();
        table.string('userId');
      });
      await db('conversations').insert([
        { id: 'conversation', userId: 'owner' },
        { id: 'other', userId: 'owner' },
        { id: 'foreign-conversation', userId: 'foreign' },
      ]);
      await users(db);
      await media(db);
      await references(db);
      await imageEdits(db);
      await realtime(db);
      await up(db);

      repository = new KnexVoiceSessionRepository(db, new KnexMediaReferenceRecorder());

      await repository.create(record());
    });

    afterEach(async () => {
      try {
        if (schema && /^gaia_voice_test_[a-f0-9]{32}$/.test(schema))
          await db.raw('DROP SCHEMA ?? CASCADE', [schema]);
      } finally {
        await db?.destroy();

        schema = undefined;
      }
    });

    it('binds media admission and renewal to the model saved for the session', async () => {
      const lease = new KnexVoiceMediaLease(db, 'worker');
      const selected: MediaAdmission = {
        version: 1, type: 'start', sessionId: 'session', userId: 'owner', ownerId: 'instance',
        epoch: 1, generation: 1, mediaGeneration: 1, model: 'gpt-live-1.1', voice: 'marin',
        instructions: '', history: [], transport: 'websocket', channelId: 'channel'
      };
      const historical = { ...record(), sessionId: 'old-model-session', modelId: 'openai:gpt-live-1' };
      await repository.create(historical);

      expect(await lease.admitOrRenew({ ...selected, sessionId: historical.sessionId }, 10)).to.equal(false);
      const azure = { ...record(), sessionId: 'azure-session', modelId: 'azure:gpt-live-1.1' };
      await repository.create(azure);
      const azureCall = { ...selected, sessionId: azure.sessionId };
      const saved = await db('realtime_sessions').where({ id: azure.sessionId }).first();
      expect(saved.provider).to.equal('azure');
      expect(await lease.admitOrRenew(azureCall, 10)).to.equal(false);
      expect(await lease.admitOrRenew({ ...selected, model: 'azure:gpt-live-1.1' }, 10)).to.equal(false);
      expect(await lease.admitOrRenew({ ...azureCall, model: 'azure:gpt-live-1.1' }, 10)).to.equal(true);

      for (const model of ['gemini-live-1', 'gemini-live-duplex-1'] as const) {
        const google = { ...record(), sessionId: model, modelId: `google:${model}`, voice: 'Fola' };
        await repository.create(google);
        const call = { ...selected, sessionId: google.sessionId, model, voice: google.voice };
        const otherModel = model === 'gemini-live-1' ? 'gemini-live-duplex-1' : 'gemini-live-1';

        expect(await lease.admitOrRenew({ ...call, model: otherModel }, 10)).to.equal(false);
        expect(await lease.admitOrRenew({ ...call, model: 'azure:gpt-live-1.1' }, 10)).to.equal(false);
        expect(await lease.admitOrRenew({ ...call, sessionId: azure.sessionId, voice: azure.voice }, 10)).to.equal(false);
        expect(await lease.admitOrRenew(call, 10)).to.equal(true);
        expect(await lease.admitOrRenew(call, 11)).to.equal(true);
      }

      expect(await lease.admitOrRenew(selected, 10)).to.equal(true);
      expect(await lease.admitOrRenew(selected, 11)).to.equal(true);
    });

    it('loads ordered captions and recordings with one owner-scoped query each', async () => {
      const entries: VoiceTranscriptEntry[] = [3, 1].map(index => ({
        id: randomUUID(),
        messageId: randomUUID(),
        sessionId: 'session',
        epoch: 1,
        revision: 1,
        index,
        speaker: 'assistant',
        text: 'Synthetic caption',
        startMs: index * 100,
        endMs: index * 100 + 50,
        partial: false
      }));

      for (const entry of entries)
        await repository.appendFragment(record(), {
          id: randomUUID(),
          sessionId: 'session',
          epoch: 1,
          sequence: entry.index,
          speaker: entry.speaker,
          text: entry.text,
          startMs: entry.startMs,
          endMs: entry.endMs,
          receivedAt: Date.now()
        }, entry);
      for (const index of [3, 1])
        await repository.saveRecording(record(), {
          id: randomUUID(),
          sessionId: 'session',
          epoch: 1,
          index,
          kind: 'assistant',
          status: 'available',
          startMs: index * 100,
          endMs: index * 100 + 50,
          sampleRate: 24000,
          channels: 1,
          timing: 'provider_timestamp',
          outputProvenance: 'generated',
          gaps: []
        });

      let queries = 0;

      const observe = () => {
        queries++;
      };

      db.on('query', observe);

      try {
        assert.deepEqual((await repository.entries('session', 'owner')).map(entry => entry.index), [1, 3]);
        assert.equal(queries, 1);

        queries = 0;

        assert.deepEqual((await repository.recordings('session', 'owner')).map(segment => segment.index), [1, 3]);
        assert.equal(queries, 1);
      } finally {
        db.removeListener('query', observe);
      }
      for (const read of [repository.entries.bind(repository), repository.recordings.bind(repository)]) {
        assert.deepEqual(await read('session', 'foreign'), []);
        assert.deepEqual(await read('missing', 'owner'), []);
      }

      await db('voice_sessions').where({ sessionId: 'session' }).update({ userId: 'replacement-owner' });

      assert.deepEqual(await repository.entries('session', 'owner'), []);
      assert.deepEqual(await repository.recordings('session', 'owner'), []);
      assert.equal((await repository.entries('session', 'replacement-owner')).length, 2);
      assert.equal((await repository.recordings('session', 'replacement-owner')).length, 2);

      await db('voice_sessions').where({ sessionId: 'session' }).delete();

      assert.deepEqual(await repository.entries('session', 'replacement-owner'), []);
      assert.deepEqual(await repository.recordings('session', 'replacement-owner'), []);
    });

    it('includes the saved conversation position only for matching materialized captions on recovery', async () => {
      const entries: VoiceTranscriptEntry[] = Array.from({ length: 5 }, (_, index) => ({
        id: randomUUID(), messageId: randomUUID(), sessionId: 'session', epoch: 1, revision: 1,
        index, speaker: 'assistant', text: 'Caption', partial: false, startMs: index * 100, endMs: index * 100 + 50
      }));

      for (const entry of entries) {
        await repository.appendFragment(record(), {
          id: randomUUID(), sessionId: entry.sessionId, epoch: entry.epoch, sequence: entry.index + 1,
          speaker: entry.speaker, text: entry.text, startMs: entry.startMs, endMs: entry.endMs, receivedAt: 1
        }, entry);
      }

      const row = (entry: VoiceTranscriptEntry, sequence: number) => ({
        id: entry.messageId, conversationId: 'conversation', realtimeSessionId: entry.sessionId,
        realtimeEntryId: entry.id, sequence
      });
      await db('messages').insert([
        row(entries[0]!, 9),
        { ...row(entries[1]!, 11), conversationId: 'foreign-conversation' },
        { ...row(entries[2]!, 12), realtimeSessionId: 'another-session' },
        { ...row(entries[3]!, 13), id: randomUUID() }
      ]);

      let queries = 0;
      const query = () => { queries++; };
      db.on('query', query);
      try {
        const recovered = await repository.entries('session', 'owner', { includeMessageSequence: true });

        assert.equal(queries, 1);
        assert.deepEqual(recovered, [{ ...entries[0], messageSequence: 9 }, ...entries.slice(1)]);
        assert.deepEqual(await repository.entries('session', 'foreign', { includeMessageSequence: true }), []);
        assert.deepEqual(await repository.entries('session', 'owner'), entries);
      } finally {
        db.removeListener('query', query);
      }
    });

    it('preserves empty, absent-state and malformed-state handling for voice reads', async () => {
      for (const state of [JSON.stringify(record()), 'null', ...(dialect === 'sqlite' ? ['invalid-json'] : [])]) {
        await db('voice_sessions').where({ sessionId: 'session' }).update({ state });

        for (const read of [repository.entries.bind(repository), repository.recordings.bind(repository)]) {
          if (state === 'invalid-json')
            await assert.rejects(read('session', 'owner'), SyntaxError);
          else
            assert.deepEqual(await read('session', 'owner'), []);
        }
      }
    });

    it('requeues only affected clips and fences an extraction when its missing tail arrives', async () => {
      const clips = new KnexVoiceClipRepository(db, new KnexMediaReferenceRecorder());
      const entry: VoiceTranscriptEntry = {
        id: randomUUID(),
        messageId: randomUUID(),
        sessionId: 'session',
        epoch: 1,
        speaker: 'assistant',
        index: 1,
        revision: 1,
        text: 'Synthetic ending',
        startMs: 100,
        endMs: 200,
        partial: false
      };

      await repository.appendFragment(record(), {
        id: 'tail-fragment',
        sessionId: 'session',
        epoch: 1,
        sequence: 1,
        speaker: 'assistant',
        text: entry.text,
        startMs: 100,
        endMs: 200,
        receivedAt: Date.now()
      }, entry);

      const segmentId = randomUUID();

      await repository.saveRecording(record(), {
        id: segmentId,
        sessionId: 'session',
        epoch: 1,
        index: 0,
        kind: 'assistant',
        status: 'available',
        startMs: 100,
        endMs: 500,
        sampleRate: 24000,
        channels: 1,
        timing: 'provider_timestamp',
        outputProvenance: 'generated',
        gaps: []
      });

      const source = {
        id: 'e'.repeat(64),
        sessionId: 'session',
        epoch: 1,
        segmentId,
        startSample: 2400,
        endSample: 4800,
        offsetSamples: 0,
        digest: 'f'.repeat(64),
        status: 'available' as const
      };

      assert.equal(await clips.sourceEndSample(record()), undefined);
      assert.equal(await clips.saveSource(record(), source), false, 'Ordinary audio does not request a caption scan');
      assert.equal(await clips.sourceEndSample(record()), 4800);
      assert.equal(await clips.sourceEndSample({ ...record(), userId: 'other' }), undefined);
      assert.equal(await clips.sourceEndSample({ ...record(), epoch: 2 }), undefined);
      assert.equal(await clips.claim(record(), entry, 'initial', Date.now()), true);

      const partial: VoiceMessageClip = {
        id: voiceClipJobId(entry),
        sessionId: 'session',
        epoch: 1,
        entryId: entry.id,
        revision: 1,
        status: 'partial',
        startSample: 2400,
        endSample: 10000,
        sources: [],
        gaps: [{ startSample: 4800, endSample: 10000 }]
      };

      partial.finalized = { generation: 1, mediaGeneration: 1, boundaryKey: '[]' };
      assert.equal(await clips.complete(record(), partial, 'initial'), true);
      assert.deepEqual((await clips.current('session', 'owner', entry.id))?.finalized, partial.finalized);
      assert.equal(await clips.claim(record(), entry, 'stale-extractor', Date.now() + 1001), true);
      assert.equal((await clips.current('session', 'owner', entry.id))?.finalized, undefined, 'A new extraction revokes final readiness');
      assert.equal(
        await clips.saveSource(record(), {
          ...source,
          id: 'a'.repeat(64),
          startSample: 4800,
          endSample: 10000
        }),
        true,
        'Claiming a partial clip preserves its missing tail range for invalidation'
      );
      assert.equal(
        await clips.complete(record(), partial, 'stale-extractor'),
        false,
        'Late coverage fences the old extraction'
      );
      assert.equal(await clips.claim(record(), entry, 'repaired', Date.now()), true);
      assert.equal(await clips.complete(record(), { ...partial, status: 'available', gaps: [] }, 'repaired'), true);
      assert.equal(
        await clips.saveSource(record(), {
          ...source,
          id: 'b'.repeat(64),
          startSample: 10000,
          endSample: 11000
        }),
        false
      );
      assert.equal((await clips.current('session', 'owner', entry.id))?.status, 'available');
      assert.equal(await clips.sourceEndSample(record()), 11000, 'Final range includes sources beyond an earlier clip query');
      assert.equal(await clips.claim(record(), entry, 'live', Date.now() + 1001), false);
      assert.equal(await clips.claim(record(), entry, 'final', Date.now() + 1001, true), true,
        'A drained final pass may refine an available live clip');
      assert.equal(await clips.claim(record(), entry, 'duplicate', Date.now() + 1001, true), false);
      assert.equal(await clips.complete(record(), { ...partial, status: 'available', gaps: [] }, 'final'), true);
      assert.equal(await clips.saveSource(record(), { ...source, id: 'c'.repeat(64), status: 'conflicting' }), true);
      const invalidated = await clips.current('session', 'owner', entry.id);
      assert.equal(invalidated?.status, 'preparing');
      assert.equal(invalidated?.finalized, undefined, 'Conflicting late audio revokes finalized readiness');
    });

    it('recovers abandoned clip claims, fences revisions and invalidates conflicting source associations', async () => {
      const clips = new KnexVoiceClipRepository(db, new KnexMediaReferenceRecorder());
      const now = Date.now();
      const entry: VoiceTranscriptEntry = {
        id: randomUUID(),
        messageId: randomUUID(),
        sessionId: 'session',
        epoch: 1,
        speaker: 'assistant',
        index: 1,
        revision: 1,
        text: 'Synthetic recording',
        startMs: 100,
        endMs: 200,
        partial: false
      };

      const project = async (revision: number) => repository.appendFragment(record(), {
        id: `fragment-${revision}`,
        sessionId: 'session',
        epoch: 1,
        sequence: revision,
        speaker: 'assistant',
        text: entry.text,
        startMs: 100,
        endMs: 200,
        receivedAt: now
      }, { ...entry, revision });

      await project(1);
      await db('voice_media_bindings').insert({
        sessionId: 'session',
        generation: 1,
        mediaGeneration: 1,
        transport: 'websocket',
        workerId: 'worker',
        status: 'active',
        leaseExpiresAt: now + 6000,
        binding: '{}'
      });

      assert.equal((await clips.recoverable(now, 8)).length, 0, 'Active media owns finalization');
      assert.equal(await clips.claim(record(), entry, 'crashed', now), true);
      assert.equal(await clips.claim(record(), entry, 'duplicate', now), false);
      assert.equal((await clips.recoverable(now + 30001, 8)).length, 1);
      assert.equal(await clips.claim(record(), entry, 'replacement', now + 30001), true);

      const mediaId = randomUUID();

      await db('users').insert({ id: 'owner' });
      await db('media').insert({
        id: mediaId,
        userId: 'owner',
        type: 'audio',
        mimeType: 'audio/wav',
        fileName: 'fixture.wav',
        bucket: 'private',
        key: mediaId,
        contentHash: 'b'.repeat(64),
        fileSize: 4844,
        origin: 'realtime_audio',
        status: 'ready',
        referenceState: 'pending_reference'
      });

      const clip: VoiceMessageClip = {
        id: voiceClipJobId(entry),
        sessionId: 'session',
        epoch: 1,
        entryId: entry.id,
        revision: 1,
        status: 'available',
        mediaId,
        startSample: 2400,
        endSample: 4800,
        sources: [],
        gaps: []
      };

      assert.equal(await clips.complete(record(), clip, 'crashed'), false);
      assert.equal(await clips.complete(record(), clip, 'replacement'), true);
      assert.equal(await clips.current('session', 'foreign', entry.id), undefined);
      assert.equal((await db('media_references').where({ ownerId: clip.id })).length, 1);

      const segmentId = randomUUID();

      await repository.saveRecording(record(), {
        id: segmentId,
        sessionId: 'session',
        epoch: 1,
        index: 0,
        kind: 'assistant',
        status: 'available',
        startMs: 100,
        endMs: 200,
        sampleRate: 24000,
        channels: 1,
        timing: 'provider_timestamp',
        outputProvenance: 'generated',
        gaps: []
      });
      await clips.saveSource(record(), {
        id: 'c'.repeat(64),
        sessionId: 'session',
        epoch: 1,
        segmentId,
        startSample: 3000,
        endSample: 4000,
        offsetSamples: 600,
        digest: 'd'.repeat(64),
        status: 'conflicting'
      });

      assert.equal((await clips.current('session', 'owner', entry.id))?.status, 'preparing');
      assert.equal((await db('media_references').where({ ownerId: clip.id })).length, 0);
      assert.equal(await clips.claim(record(), entry, 'old-revision', Date.now()), true);

      await project(2);

      assert.equal(await clips.complete(record(), clip, 'old-revision'), false, 'Obsolete extraction never attaches');
      assert.equal((await clips.recoverable(now + 30001, 8))[0].entry.revision, 2);
    });

    it('reports finalization until the writer retires or expires, including bounded recovery ownership', async () => {
      const clips = new KnexVoiceClipRepository(db, new KnexMediaReferenceRecorder());
      const now = Date.now();

      await db('voice_media_bindings').insert({
        sessionId: 'session',
        generation: 1,
        mediaGeneration: 1,
        transport: 'websocket',
        workerId: 'worker',
        status: 'active',
        leaseExpiresAt: now + 6000,
        binding: '{}'
      });

      assert.equal(await repository.mediaFinalizationOwned('session', 1, now), true);
      assert.equal(await repository.mediaFinalizationOwned('other', 1, now), false);
      assert.equal(await repository.mediaFinalizationOwned('session', 2, now), false);

      await db('voice_media_bindings').update({ status: 'finalizing', leaseExpiresAt: now + 60000 });

      assert.equal(await repository.mediaFinalizationOwned('session', 1, now + 6000), true);
      assert.equal(await repository.mediaFinalizationOwned('session', 1, now + 60001), false);

      await db('voice_media_bindings').update({ status: 'retired', leaseExpiresAt: 0 });

      assert.equal(await repository.mediaFinalizationOwned('session', 1, now), false);

      const entry: VoiceTranscriptEntry = {
        id: randomUUID(),
        messageId: randomUUID(),
        sessionId: 'session',
        epoch: 1,
        speaker: 'assistant',
        index: 1,
        revision: 1,
        text: 'Synthetic recording',
        startMs: 100,
        endMs: 200,
        partial: false
      };

      await repository.appendFragment(record(), {
        id: 'fragment',
        sessionId: 'session',
        epoch: 1,
        sequence: 1,
        speaker: 'assistant',
        text: entry.text,
        startMs: 100,
        endMs: 200,
        receivedAt: now
      }, entry);

      assert.equal(await clips.claim(record(), entry, 'recovery', now), true);
      assert.equal(await repository.mediaFinalizationOwned('session', 1, now), true);
      assert.equal(await repository.mediaFinalizationOwned('session', 1, now + 30001), false);

      await clips.complete(record(), {
        id: voiceClipJobId(entry),
        sessionId: 'session',
        epoch: 1,
        entryId: entry.id,
        revision: 1,
        status: 'unavailable',
        reason: 'missing_audio',
        startSample: 2400,
        endSample: 4800,
        sources: [],
        gaps: [{ startSample: 2400, endSample: 4800 }]
      }, 'recovery');

      assert.equal(await repository.mediaFinalizationOwned('session', 1, now), false);
      assert.equal((await clips.current('session', 'owner', entry.id))?.reason, 'missing_audio');

      const revised = { ...entry, revision: 2, text: 'Revised recording' };
      await repository.appendFragment(record(), {
        id: 'revision-2', sessionId: 'session', epoch: 1, sequence: 2,
        speaker: 'assistant', text: revised.text, startMs: 100, endMs: 200, receivedAt: now
      }, revised);
      assert.equal(await clips.claim(record(), revised, 'superseded', now), true);
      assert.equal(await repository.mediaFinalizationOwned('session', 1, now), true,
        'A current extraction must still block interim replay');
      await repository.appendFragment(record(), {
        id: 'revision-3', sessionId: 'session', epoch: 1, sequence: 3,
        speaker: 'assistant', text: 'Final recording', startMs: 100, endMs: 300, receivedAt: now
      }, { ...revised, revision: 3, text: 'Final recording', endMs: 300 });
      assert.equal(await repository.mediaFinalizationOwned('session', 1, now), false,
        'A superseded extraction cannot publish and must not block current replay');
      assert.equal(Number((await db('voice_message_clips').where({ ownerId: 'superseded' }).first()).leaseExpiresAt), now + 30000,
        'The check does not cancel another extraction or pretend its lease expired');
    });

    it('admits only one concurrent replacement and preserves message metadata through migration rollback', async () => {
      expect(await db.schema.hasColumn('messages', 'voiceMetadata')).to.equal(true);

      const outcomes = await Promise.all([
        repository.replace('session', 'owner', 'instance-a', 101),
        repository.replace('session', 'owner', 'instance-b', 101),
      ]);

      expect(outcomes.filter(Boolean)).to.have.length(1);
      expect((await repository.find('session', 'owner'))?.epoch).to.equal(2);

      await down(db);

      expect(await db.schema.hasColumn('messages', 'voiceMetadata')).to.equal(false);
      expect(await db.schema.hasTable('messages')).to.equal(true);
    });

    it('persists every batched fragment once and projects each entry at its latest revision', async () => {
      const messageIds = { reply: randomUUID(), ack: randomUUID() };
      const updates = Array.from({ length: 8 }, (_, n) => {
        const id = n < 6 ? 'reply' : 'ack';

        return {
          fragment: {
            id: `fragment-${n}`,
            sessionId: 'session',
            epoch: 1,
            sequence: n + 1,
            speaker: 'assistant' as const,
            text: `part-${n}`,
            startMs: n * 200,
            endMs: (n + 1) * 200,
            receivedAt: n
          },
          entry: {
            id,
            messageId: messageIds[id],
            sessionId: 'session',
            epoch: 1,
            speaker: 'assistant' as const,
            index: id === 'reply' ? 0 : 1,
            revision: n + 1,
            text: `caption-through-${n}`,
            startMs: 0,
            endMs: (n + 1) * 200,
            partial: true
          }
        };
      });

      assert.equal(await repository.appendFragments(record(), updates), true);
      assert.equal(await repository.appendFragments(record(), updates), false);
      assert.equal((await db('voice_transcript_fragments')).length, 8);

      const entries = await repository.entries('session', 'owner');

      assert.deepEqual(entries.map(entry => [entry.id, entry.revision, entry.text]), [['reply', 6, 'caption-through-5'], ['ack', 8, 'caption-through-7']]);
      await assert.rejects(repository.appendFragments({ ...record(), generation: 2 }, updates), /generation/);
    });

    it('claims a voice operation once, preserves uncertain outcomes and cascades only on session deletion', async () => {
      const operations = new KnexVoiceToolOperationRepository(db);
      const input = {
        id: 'operation',
        sessionId: 'session',
        userId: 'owner',
        runId: 'run',
        taskId: 'task',
        taskRevision: 1,
        providerCallId: 'provider-call',
        functionName: 'lookup',
        state: 'started' as const
      };
      await repository.claimDelegation(record(), {
        id: 'operation-task', sessionId: 'session', epoch: 1, providerDelegationId: 'operation-provider',
        offsetMs: 0, contextRevision: 0, taskId: 'task', taskRevision: 1,
        runId: 'run', triggerMessageId: 'input', status: 'claimed', resultDelivered: false
      });
      const claims = await Promise.all([operations.claim(input), operations.claim({ ...input, id: 'duplicate' })]);

      expect(claims.filter(Boolean)).to.have.length(1);
      expect(await operations.list('run', 'foreign')).to.deep.equal([]);

      const [claimed] = await operations.list('run', 'owner');

      await operations.finish(claimed.id, 'uncertain');

      await assert.rejects(operations.finish(claimed.id, 'completed'), /already finalized/);
      expect(await operations.claim({ ...input, id: 'retry' })).to.equal(false);

      await repository.update({ ...record(), status: 'closed' });

      expect((await operations.list('run', 'owner'))[0].state).to.equal('uncertain');

      await db('realtime_sessions').where({ id: 'session' }).del();

      expect(await operations.list('run', 'owner')).to.deep.equal([]);
    });

    it('preserves manual End committed between the replacement read and CAS', async () => {
      const closed: VoiceSessionRecord = {
        ...record(),
        status: 'closed',
        leaseExpiresAt: 0,
        updatedAt: 101
      };
      const interleaved = new KnexVoiceSessionRepository(afterVoiceSessionRead(db, async trx => {
        await trx('voice_sessions').where({
          sessionId: 'session',
          userId: 'owner',
          epoch: 1,
          generation: 1
        })
          .update({
            status: closed.status,
            leaseExpiresAt: 0,
            state: JSON.stringify(closed)
          });
        await trx('realtime_sessions').where({ id: 'session' })
          .update({ status: 'closed', endedAt: new Date(closed.updatedAt) });
      }), new KnexMediaReferenceRecorder());

      assert.equal(await interleaved.replace('session', 'owner', 'replacement', 101), undefined);
      assert.deepEqual(await repository.find('session', 'owner'), closed);
      assert.equal((await db('voice_sessions').where({ sessionId: 'session' }).first()).status, 'closed');
      assert.equal((await db('realtime_sessions').where({ id: 'session' }).first()).status, 'closed');
    });

    it('never replaces a session already closed by manual End', async () => {
      const closed: VoiceSessionRecord = {
        ...record(),
        status: 'closed',
        leaseExpiresAt: 0,
        updatedAt: 101
      };

      assert.equal(await repository.update(closed), true);
      assert.equal(await repository.replace('session', 'owner', 'replacement', 102), undefined);
      assert.deepEqual(await repository.find('session', 'owner'), closed);
    });

    for (const change of ['lease renewal', 'generation replacement'] as const) {
      it(`preserves a competing ${change} committed between the replacement read and CAS`, async () => {
        const competing: VoiceSessionRecord = change === 'lease renewal'
          ? {
            ...record(),
            leaseExpiresAt: 200,
            updatedAt: 101
          }
          : {
            ...record(),
            ownerId: 'winner',
            epoch: 2,
            generation: 2,
            leaseExpiresAt: 0,
            updatedAt: 101
          };
        const interleaved = new KnexVoiceSessionRepository(afterVoiceSessionRead(db, async trx => {
          await trx('voice_sessions').where({ sessionId: 'session', userId: 'owner' }).update({
            epoch: competing.epoch,
            generation: competing.generation,
            leaseExpiresAt: competing.leaseExpiresAt,
            state: JSON.stringify(competing)
          });
        }), new KnexMediaReferenceRecorder());

        assert.equal(await interleaved.replace('session', 'owner', 'loser', 101), undefined);
        assert.deepEqual(await repository.find('session', 'owner'), competing);
      });
    }

    it('serializes recovery with the conversation ownership lock', async function() {
      if (dialect !== 'postgres') this.skip();

      const move = await db.transaction();
      await move('conversations').where({ id: 'conversation' }).forUpdate().first();
      let settled = false;
      const replacement = repository.replace('session', 'owner', 'replacement', 101)
        .finally(() => { settled = true; });

      try {
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(settled, false, 'Recovery must wait for the conversation transaction');
        await move('conversations').where({ id: 'conversation' }).update({ userId: 'foreign' });
        await move.commit();

        assert.equal(await replacement, undefined);
        assert.equal((await repository.find('session', 'owner'))?.generation, 1);
      } finally {
        if (!move.isCompleted()) await move.rollback();
        await replacement;
      }
    });

    it('authorizes recovery and fences an obsolete generation after lease replacement', async () => {
      expect(await repository.find('session', 'foreign')).to.be.undefined;
      expect(await repository.replace('session', 'owner', 'second', 50)).to.be.undefined;
      assert.deepEqual(await repository.find('session', 'owner'), record());

      const replacement = await repository.replace('session', 'owner', 'second', 101);

      expect(replacement?.epoch).to.equal(2);
      expect(replacement?.generation).to.equal(2);
      expect(replacement?.ownerId).to.equal('second');
      expect(replacement?.status).to.equal('connecting');
      expect(replacement?.leaseExpiresAt).to.equal(30101);
      expect(replacement?.recordingStatus).to.equal('off');
      expect(await repository.update({ ...record(), usageSeconds: 9 })).to.equal(false);
      await assert.rejects(repository.saveEpoch(record(), 'provider-old'));

      await repository.saveEpoch(replacement!, 'provider-new');
    });

    it('pages calls without transcripts in stable time and identity order and never accepts a foreign cursor', async () => {
      for (let index = 0; index < 28; index++)
        await repository.create({ ...record(), sessionId: `call-${String(index).padStart(2, '0')}`, startedAt: 100 });

      await repository.create({
        ...record(),
        sessionId: 'foreign',
        userId: 'foreign',
        conversationId: 'foreign-conversation',
        startedAt: 200
      });
      await repository.create({
        ...record(),
        sessionId: 'another-chat',
        conversationId: 'other',
        startedAt: 200
      });

      const first = await repository.listByConversation('conversation', 'owner');

      assert.equal(first.length, 26);
      assert.equal(first[0].sessionId, 'call-27');

      const second = await repository.listByConversation('conversation', 'owner', first[24].sessionId);

      assert.deepEqual(second.map(session => session.sessionId), ['call-02', 'call-01', 'call-00', 'session']);
      assert.deepEqual(await repository.listByConversation('conversation', 'owner', 'foreign'), []);
      assert.deepEqual(await repository.listByConversation('other', 'owner', 'call-27'), []);
      assert.equal((await db('realtime_entries')).length, 0);
    });

    it('retains positive deletion evidence for cascaded session deletion without inventing it for an unknown deployment', async () => {
      expect(await repository.wasDeleted('session')).to.equal(false);

      await db('realtime_sessions').where({ id: 'session' }).del();

      expect(await repository.find('session', 'owner')).to.be.undefined;
      expect(await repository.wasDeleted('session')).to.equal(true);
      expect(await repository.wasDeleted('another-deployment-session')).to.equal(false);
    });

    it('claims provider delegations once without creating a synthetic turn or user message', async () => {
      const delegation: VoiceDelegationRecord = {
        id: 'delegation',
        sessionId: 'session',
        epoch: 1,
        providerDelegationId: 'provider-id',
        offsetMs: 2,
        contextRevision: 0,
        status: 'awaiting_context',
        runId: 'reserved-run',
        resultDelivered: false
      };

      expect(await repository.claimDelegation(record(), delegation)).to.equal(true);
      expect(await repository.claimDelegation(record(), { ...delegation, id: 'duplicate' })).to.equal(false);
      expect(await repository.delegations('session', 'foreign')).to.deep.equal([]);
      expect(await db('realtime_turns')).to.have.length(0);

      const stale = { ...delegation };
      delegation.status = 'superseded';

      await repository.updateDelegation(record(), delegation);

      stale.status = 'completed';

      await assert.rejects(repository.updateDelegation(record(), stale), /Obsolete voice task revision/);
      expect((await repository.delegations('session', 'owner'))[0].status).to.equal('superseded');
    });

    it('keeps unknown final usage incomplete and rolls back only additive tables', async () => {
      expect(await repository.expire(101)).to.equal(1);
      expect((await repository.find('session', 'owner'))?.status).to.equal('disconnected');
      expect((await repository.find('session', 'owner'))?.usageComplete).to.equal(false);

      await down(db);

      expect(await db.schema.hasTable('voice_sessions')).to.equal(false);
      expect(await db('realtime_sessions')).to.have.length(1);
    });

    it('pins a completed recording using the real media ownership constraint', async () => {
      const mediaId = '11111111-1111-4111-8111-111111111111';

      await db('users').insert({ id: 'owner' });
      await db('media').insert({
        id: mediaId,
        userId: 'owner',
        type: 'audio',
        mimeType: 'audio/wav',
        fileName: 'fixture.wav',
        bucket: 'private',
        key: mediaId,
        contentHash: 'a'.repeat(64),
        fileSize: 48,
        origin: 'realtime_audio',
        status: 'ready',
        referenceState: 'pending_reference'
      });
      await repository.saveRecording(record(), {
        id: 'segment',
        sessionId: 'session',
        epoch: 1,
        index: 0,
        kind: 'full_call',
        status: 'available',
        startMs: 100,
        endMs: 200,
        mediaId,
        sampleRate: 24_000,
        channels: 2,
        timing: 'gaia_monotonic',
        outputProvenance: 'generated',
        gaps: []
      });

      expect(await db('media_references').where({ ownerType: 'voice_recording', ownerId: 'segment' })).to.have.length(1);
      expect((await repository.recordings('session', 'owner'))[0].mediaId).to.equal(mediaId);

      await down(db);

      expect(await db('media_references')).to.have.length(0);
    });

    const claimed = (): VoiceDelegationRecord => ({
      id: 'dispatch',
      sessionId: 'session',
      epoch: 1,
      providerDelegationId: 'provider-dispatch',
      offsetMs: 1,
      contextRevision: 2,
      triggerMessageId: 'input',
      status: 'claimed',
      runId: 'reserved-run',
      resultDelivered: false
    });

    it('keeps older questions reachable when another device resolves the pending-call cursor', async () => {
      for (let i = 1; i <= 26; i++) {
        const session = { ...record(), sessionId: `call-${i}`, startedAt: i + 1 };
        await repository.create(session);
        await repository.claimDelegation(session, {
          ...claimed(),
          id: `task-${i}`,
          runId: `run-${i}`,
          sessionId: session.sessionId,
          status: 'awaiting_context',
          requestContext: {
            id: `request-${i}`,
            revision: 1,
            state: i === 1 ? 'needs_attention' : 'awaiting_clarification',
            evidence: [],
            summary: 'Check the weather',
            question: { id: `question-${i}`, text: 'Which city?' },
            lastReviewedInputRevision: 1
          }
        });
      }

      const first = await repository.listByConversation('conversation', 'owner', undefined, true);
      const cursor = first[24];
      assert.equal(cursor.sessionId, 'call-2');
      const [answered] = await repository.delegations(cursor.sessionId, 'owner');
      await repository.updateDelegation(cursor, {
        ...answered,
        status: 'completed',
        requestContext: { ...answered.requestContext!, state: 'resolved', revision: 2 }
      });

      const next = await repository.listByConversation('conversation', 'owner', cursor.sessionId, true);
      assert.deepEqual(next.map(session => session.sessionId), ['call-1']);
      assert.deepEqual(await repository.listByConversation('conversation', 'foreign', cursor.sessionId, true), []);
      const current = await repository.listByConversation('conversation', 'owner', undefined, true);
      assert.equal(current.length, 25);
      assert(!current.some(session => session.sessionId === cursor.sessionId));
    });

    it('recovers a terminal control review once without exposing or dispatching a new Run', async () => {
      const terminal: VoiceDelegationRecord = {
        ...claimed(),
        id: 'terminal-review',
        triggerMessageId: undefined,
        status: 'awaiting_context',
        reviewScope: 'existing_work',
        requestReviewPending: true,
        providerDelegationId: 'gaia-context:terminal:finished-run',
        terminalReview: { taskId: 'weather', runId: 'finished-run' },
        inputSpan: {
          entryId: 'caption',
          messageId: 'input',
          start: 0,
          text: 'Cancel my weather task.',
          prefixHash: 'captured-prefix',
          endMs: 2000
        }
      };

      expect(await repository.claimDelegation(record(), terminal)).to.equal(true);
      expect(await repository.claimDelegation(record(), { ...terminal, id: 'duplicate' })).to.equal(false);

      await repository.update({ ...record(), status: 'closed', leaseExpiresAt: 0 });

      const recovered = new KnexVoiceSessionRepository(db, new KnexMediaReferenceRecorder());

      expect((await recovered.recoveryCandidates(100, '', 10)).map(session => session.sessionId)).to.deep.equal(['session']);

      const saved = (await recovered.delegations('session', 'owner'))[0];

      expect(saved.terminalReview).to.deep.equal(terminal.terminalReview);
      expect(saved.inputSpan).to.deep.equal(terminal.inputSpan);

      const dispatch = new KnexVoiceTaskDispatchRepository(db);

      expect(await dispatch.claim(record(), saved.id, 'worker', 100)).to.be.undefined;

      await recovered.updateDelegation(record(), {
        ...saved,
        status: 'completed',
        requestReviewPending: false,
        resultDelivered: true
      });

      expect(await recovered.recoveryCandidates(100, '', 10)).to.deep.equal([]);
    });

    it('withdraws a changed caption once and allows the reviewed request to reclaim its reserved Run', async () => {
      const request = claimed();
      request.acceptedInput = 'Look up Detroit';
      request.firstToolProposal = { name: 'lookup', arguments: '{"city":"Detroit"}', messageId: 'input',
        runId: request.runId, contextRevision: 2, sourceHash: 'old', contextHash: 'old', schemaHash: 'old' };
      await repository.claimDelegation(record(), request);
      const dispatch = new KnexVoiceTaskDispatchRepository(db);
      const lease = (await dispatch.claim(record(), request.id, 'owner', 100))!;

      expect(await dispatch.withdrawChangedCaption({ ...lease, token: 'stale' })).to.equal(undefined);
      const reopened = await dispatch.withdrawChangedCaption(lease);
      assert(reopened);
      expect(reopened).to.include({ status: 'awaiting_context', changedCaptionMessageId: 'input', runAdmitted: false });
      expect(reopened.firstToolProposal).to.equal(undefined);
      expect(reopened.acceptedInput).to.equal(undefined);
      expect(await dispatch.claim(record(), request.id, 'worker', 200)).to.equal(undefined);
      expect(await dispatch.complete(lease, 'dispatched')).to.equal(undefined);

      await repository.updateDelegation(record(), { ...reopened, status: 'claimed', acceptedInput: 'Look up Boston' });
      const next = await dispatch.claim(record(), request.id, 'new', 300);
      expect(next?.delegation).to.include({ runId: request.runId, acceptedInput: 'Look up Boston' });
      expect(next?.attempts).to.equal(1);
    });

    it('leases one durable dispatch and fences a crashed dispatcher without changing the reserved Run ID', async () => {
      await repository.claimDelegation(record(), claimed());

      const dispatch = new KnexVoiceTaskDispatchRepository(db);
      const candidates = await Promise.all([dispatch.claim(record(), 'dispatch', 'first', 10), dispatch.claim(record(), 'dispatch', 'second', 10)]);
      const initial = candidates.find(Boolean)!;

      expect(candidates.filter(Boolean)).to.have.length(1);
      expect(await dispatch.claim({ ...record(), userId: 'foreign' }, 'dispatch', 'foreign', 70_000)).to.be.undefined;

      const replacement = await dispatch.claim(record(), 'dispatch', 'replacement', 70_000);

      expect(replacement?.delegation.runId).to.equal('reserved-run');
      expect(replacement?.attempts).to.equal(2);
      expect(await dispatch.renew(initial, 70_001)).to.equal(false);
      expect(await dispatch.complete(initial, 'dispatched')).to.be.undefined;
      expect((await dispatch.complete(replacement!, 'dispatched'))?.status).to.equal('dispatched');
      expect((await repository.delegations('session', 'owner'))[0].runId).to.equal('reserved-run');
      expect(await dispatch.claim(record(), 'dispatch', 'duplicate', 90_000)).to.be.undefined;
    });

    it('keeps accepted dispatch across End Call but fences superseded work and obeys retry backoff', async () => {
      await repository.claimDelegation(record(), claimed());
      await repository.update({ ...record(), status: 'closed', leaseExpiresAt: 0 });

      expect((await repository.recoveryCandidates(100, '', 10)).map(session => session.sessionId)).to.deep.equal(['session']);

      const dispatch = new KnexVoiceTaskDispatchRepository(db);
      const lease = (await dispatch.claim(record(), 'dispatch', 'first', 100))!;

      await dispatch.fail(lease, 'temporarily_unavailable', 5000, false);

      expect(await dispatch.claim(record(), 'dispatch', 'early', 4999)).to.be.undefined;

      const retry = (await dispatch.claim(record(), 'dispatch', 'retry', 5000))!;
      const task = (await repository.delegations('session', 'owner'))[0];
      task.status = 'superseded';

      await repository.updateDelegation(record(), task);

      expect(await dispatch.complete(retry, 'dispatched')).to.be.undefined;
      expect((await repository.delegations('session', 'owner'))[0].status).to.equal('superseded');
      expect(await repository.recoveryCandidates(100, '', 10)).to.deep.equal([]);
    });

    it('recovers accepted admission across provider generations and records exhausted dispatch truthfully', async () => {
      await repository.claimDelegation(record(), claimed());

      const dispatch = new KnexVoiceTaskDispatchRepository(db);
      const lease = (await dispatch.claim(record(), 'dispatch', 'first', 10))!;

      await repository.replace('session', 'owner', 'replacement', 101);
      await dispatch.fail(lease, 'voice_input_not_found', 500, true);

      const task = (await repository.delegations('session', 'owner'))[0];

      expect(task.status).to.equal('failed');
      expect(task.dispatchErrorCode).to.equal('voice_input_not_found');
      expect(await dispatch.claim(record(), 'dispatch', 'duplicate', 90000)).to.be.undefined;
    });

    for (const outcome of ['admitted', 'needs_attention'] as const)
      it(`projects ${outcome} with a newer request revision after dispatch`, async () => {
        const task = claimed();
        task.requestContext = {
          id: task.id,
          revision: 2,
          state: 'accepted_for_dispatch',
          evidence: [],
          summary: 'Weather',
          instruction: 'Get weather for Monroe, Michigan',
          lastReviewedInputRevision: 1
        };

        await repository.claimDelegation(record(), task);

        const dispatch = new KnexVoiceTaskDispatchRepository(db);
        const lease = (await dispatch.claim(record(), 'dispatch', 'first', 10))!;

        if (outcome === 'admitted')
          await dispatch.complete(lease, 'dispatched');
        else
          await dispatch.fail(lease, 'voice_input_not_found', 500, true);

        const updated = (await repository.delegations('session', 'owner'))[0];

        expect(updated.requestContext!.state).to.equal(outcome);
        expect(updated.requestContext!.revision).to.equal(3);
        expect((await db('voice_delegations').where({ id: task.id }).first()).requestState).to.equal(outcome);
      });
  });
