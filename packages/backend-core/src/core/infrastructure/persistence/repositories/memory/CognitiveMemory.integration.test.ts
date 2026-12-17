import assert from 'node:assert/strict';
import { expect } from 'chai';
import knex, { type Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { up as createMessages } from '../../db/knex/migrations/messages/20250623010752_create_messages_table.js';
import { up as migrateSpoken, down as dropSpoken } from '../../db/knex/migrations/memories/20261209000100_add_voice_memory_candidates.js';
import type { VoiceTranscriptUpdate } from '../../../../domain/models/voice/VoiceSession.js';
import { up as migrateFresh } from '../../db/knex/migrations/memories/20261208000200_add_fresh_chats.js';
import { up, down } from '../../db/knex/migrations/memories/20261208000100_add_cognitive_memory.js';
import { queryHistoricalMemory } from '../../../../application/services/memory/HistoricalMemoryQuery.js';
import { KnexCognitiveMemoryStore } from './KnexCognitiveMemoryStore.js';
import { recordAuthorizedMemoryTurn, admitSpokenSession, stageSpokenEntries, finishSpokenEntries } from './MemorySourceAdmission.js';
import { MemoryActionService } from '../../../../application/services/memory/MemoryActionService.js';
import { MemoryConsolidation } from '../../../../application/services/memory/MemoryConsolidation.js';
import { KnexMemoryDao } from '../../dao/knex/KnexMemoryDao.js';

for (const dialect of ['sqlite', ...(process.env.GAIA_MEMORY_TEST_PG ? ['pg'] : [])]) {
  describe('Background memory on ' + dialect, () => {
    let db: Knex, admin: Knex | undefined, schema: string, store: KnexCognitiveMemoryStore;
    const personal = { version: 1, projectId: null, mode: 'default' } as const;
    let time: number;
    const claims = [
      { kind: 'semantic', state: 'reported', quote: 'Production runs on Azure.', verification: '' },
      { kind: 'episodic', state: 'reported', quote: 'Yesterday staging was down.', verification: '' },
      {
        kind: 'procedural',
        state: 'verified',
        quote: 'I renewed the staging certificate.',
        verification: 'I verified TLS against staging.',
      },
      { kind: 'prospective', state: 'open', quote: 'Tomorrow I will check backups.', verification: '' },
      { kind: 'user_model', state: 'stated', quote: 'I prefer a staging check first.', verification: '' },
    ].map((c) => ({ ...c, previousId: null }));
    const statement = claims
      .flatMap((c) => [c.quote, c.verification])
      .filter(Boolean)
      .join(' ');
    beforeEach(async () => {
      if (dialect === 'pg') {
        // The caller supplies a disposable database. No existing tables are touched.
        admin = knex({ client: 'pg', connection: process.env.GAIA_MEMORY_TEST_PG });
        schema = 'memory_test_' + randomUUID().replaceAll('-', '');
        await admin.raw('CREATE SCHEMA ??', [schema]);
        db = knex({ client: 'pg', connection: process.env.GAIA_MEMORY_TEST_PG, searchPath: [schema] });
      } else {
        db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
        await db.raw('PRAGMA foreign_keys = ON');
      }
      await db.schema.createTable('users', (t) => t.string('id').primary());
      await db.schema.createTable('projects', (t) => {
        t.string('id').primary();
        t.string('userId');
        t.string('memoryMode');
      });
      await db.schema.createTable('conversations', (t) => {
        t.string('id').primary();
        t.string('assistantId');
        t.string('userId');
        t.string('projectId');
        t.string('purpose');
      });
      await db.schema.createTable('conversation_participants', (t) => {
        t.string('conversationId');
        t.string('userId');
        t.string('participantType');
      });
      await db.schema.createTable('conversation_recall_preferences', (t) => {
        t.string('userId');
        t.boolean('enabled');
      });
      await createMessages(db);
      await db.schema.createTable('memories', (t) => {
        t.uuid('id').primary();
        t.text('content');
        t.string('userId');
        t.string('projectId');
        t.string('contentHash');
        t.timestamp('updatedAt');
        t.timestamp('createdAt');
        t.string('scopeKey');
        t.string('sourceConversationId');
        t.unique(['userId', 'scopeKey', 'contentHash']);
      });
      await db.schema.createTable('watchers', (t) => {
        t.uuid('id').primary();
        t.string('userId');
      });
      await db.schema.createTable('watcher_checks', (t) => {
        t.uuid('id').primary();
        t.uuid('watcherId');
        t.string('status');
        t.string('completedAt');
      });
      await db.schema.createTable('workflow_executions', (t) => {
        t.uuid('id').primary();
        t.uuid('workflowId');
        t.string('userId');
        t.string('status');
        t.string('updatedAt');
      });
      await db.schema.createTable('task_executions', (t) => {
        t.string('id').primary();
        t.string('userId');
        t.uuid('taskDefinitionId');
      });
      await db.schema.createTable('task_delivery_attempts', (t) => {
        t.string('id').primary();
        t.string('taskExecutionId');
        t.string('status');
        t.timestamp('updatedAt');
      });
      await db.schema.createTable('runs', (t) => {
        t.uuid('id').primary();
        t.string('triggerMessageId');
        t.string('status');
        t.timestamp('completedAt');
        t.string('conversationId');
        t.string('origin');
        t.string('userId');
      });
      await db.schema.createTable('run_execution_snapshots', (t) => {
        t.uuid('runId').primary();
        t.jsonb('payload');
      });
      await db.schema.createTable('memory_embeddings', (t) => t.uuid('memoryId'));
      await up(db);
      await migrateFresh(db);
      await db('users').insert([{ id: 'owner' }, { id: 'other' }]);
      await db('conversations').insert({ id: 'chat', userId: 'owner', purpose: 'chat' });
      await db('conversation_participants').insert({
        conversationId: 'chat',
        userId: 'owner',
        participantType: 'user',
      });
      store = new KnexCognitiveMemoryStore(db);
      time = Date.now() + 1000;
    });
    afterEach(async () => {
      try {
        await down(db);
      } finally {
        await db.destroy();
        if (admin) {
          await admin.raw('DROP SCHEMA ?? CASCADE', [schema]);
          await admin.destroy();
          admin = undefined;
        }
      }
    });

    async function turn(text: string, origin = 'interactive', conversationId = 'chat') {
      const messageId = randomUUID(),
        runId = randomUUID();
      await db('messages').insert({
        id: messageId,
        conversationId,
        role: 'user',
        timestamp: new Date(time),
        content: JSON.stringify([{ type: 'text', text }]),
      });
      await db('runs').insert({
        id: runId,
        triggerMessageId: messageId,
        conversationId,
        origin,
        userId: 'owner',
      });
      await db('run_execution_snapshots').insert({
        runId,
        payload: JSON.stringify({ contextScope: personal }),
      });
      await db.transaction((tx) => recordAuthorizedMemoryTurn(tx, 'owner', runId, messageId, null));
      return { messageId, runId };
    }

    it('recovers an omitted clock promise only from a newly authorized statement', async () => {
      const quote = 'I will send the observatory report at five p.m.';
      await store.setLearning('owner', true);
      let since: number | undefined;
      const worker = new MemoryConsolidation(
        store,
        { propose: async () => ({ items: [] }) },
        () => time,
        { clockGrant: async () => since },
      );
      const run = async () => {
        expect(await worker.runCycle(new AbortController().signal)).to.deep.equal({ processed: 1, failed: 0 });
      };
      await turn(quote);
      await run();
      expect(await store.list('owner', personal)).to.be.empty;
      const sources = [];
      for (const conversationId of ['first-call', 'second-call']) {
        time += 10000;
        since = time - 1;
        await db('conversations').insert({ id: conversationId, userId: 'owner', purpose: 'chat' });
        await db('conversation_participants').insert({ conversationId, userId: 'owner', participantType: 'user' });
        const { messageId } = await turn(quote, 'interactive', conversationId);
        sources.push(messageId);
        await run();
        const rows = await store.list('owner', personal, 'prospective');
        expect(rows.map(row => row.messageId)).to.have.members(sources);
        expect(rows.every(row => row.quote === quote && row.previousId === null)).to.equal(true);
      }
    });

    it('keeps both clarification turns private, consecutive and bound to their original content', async () => {
      await store.setLearning('owner', true);
      const { messageId: first } = await turn('I will send the report at 5 PM.');
      const id = randomUUID();
      const question = 'Which day do you mean?';
      const content = (text: string) => JSON.stringify([{ type: 'text', text }]);
      const message = (id: string) => db('messages').where({ id });
      await message(first).update({ sequence: 1 });
      await db('messages').insert({
        id,
        conversationId: 'chat',
        role: 'assistant',
        sequence: 2,
        content: content(question),
        timestamp: new Date(time),
      });
      const { messageId: last } = await turn('Tomorrow.');
      await message(last).update({ sequence: 3 });
      const read = (user = 'owner') => store.adjacentReplies(user, [first]);
      expect(await read('other')).to.be.empty;
      expect((await read())[0]).to.include({
        statementId: first,
        answerId: last,
        question,
        answer: 'Tomorrow.',
      });
      await message(last).update({ sequence: 4 });
      expect(await read()).to.be.empty;
      const session = randomUUID();
      await db('messages').whereIn('id', [first, id, last]).update({ realtimeSessionId: session });
      const extra = randomUUID();
      await message(id).update({ content: content('Mm-hmm.') });
      await db('messages').insert({
        id: extra,
        conversationId: 'chat',
        role: 'assistant',
        sequence: 3,
        content: content(question),
        timestamp: new Date(time),
        realtimeSessionId: session,
      });
      expect((await read())[0]).to.include({ question: 'Mm-hmm.', nextCaption: question });
      await message(extra).update({ role: 'user' });
      expect(await read()).to.be.empty;
      await message(extra).update({ role: 'assistant' });
      await message(last).update({ realtimeSessionId: randomUUID() });
      expect(await read()).to.be.empty;
      await message(last).update({ realtimeSessionId: session });
      expect(await read()).to.have.length(1);
      await db('memory_sources').where({ messageId: last }).update({ allowSupport: false });
      expect(await read()).to.be.empty;
      await db('memory_sources').where({ messageId: last }).update({ allowSupport: true });
      await db('conversations').where({ id: 'chat' }).update({ fresh: true });
      expect(await read()).to.be.empty;
      await db('conversations').where({ id: 'chat' }).update({ fresh: false });
      await message(last).update({ content: content('Today.') });
      expect(await read()).to.be.empty;
    });

    it('retrieves late-reported calendar evidence independently of record time, owner, consent and deletion',async()=>{
      await store.setLearning('owner', true);
      const quote='The Zephyr cluster used Quartz from 2026-01-01 until 2026-04-01.';
      time=Math.max(time,Date.UTC(2026,11,10));
      await turn(quote);
      const cycle=await new MemoryConsolidation(store,{propose:async()=>({items:[{...claims[0],quote}]})},()=>time).runCycle(new AbortController().signal);
      expect(cycle).to.deep.equal({processed:1,failed:0});
      const ask=(day:string,owner='owner')=>queryHistoricalMemory(store,owner,personal,day,undefined,'Zephyr');
      const middle=await ask('2026-03-01');
      expect(middle.memories.map(m=>m.quote)).to.deep.equal([quote]);
      expect(middle.onRecord).to.be.empty;
      expect((await ask('2026-01-01')).match).to.equal('dated_evidence');
      expect((await ask('2026-04-01')).match).to.equal('unknown');
      expect((await ask('2026-03-01','other')).memories).to.be.empty;
      const dao = new KnexMemoryDao(db);
      const saved = await dao.saveMemory({userId:'owner',contextScope:personal,content:quote,contentHash:'zephyr-test'});
      const asSaved = await ask('2026-03-01');
      expect(asSaved.savedFacts.map(r=>r.id)).to.deep.equal([saved.id]);
      expect((await ask('2026-04-01')).savedFacts).to.be.empty;
      const preference = await dao.saveMemory({userId:'owner',contextScope:personal,content:'I prefer Quartz since January 1, 2026.',contentHash:'dated-preference'});
      const preferences = await queryHistoricalMemory(store,'owner',personal,'2026-03-01','user_model','Quartz');
      expect(preferences.savedFacts.map(r=>r.id)).to.deep.equal([preference.id]);
      expect((await ask('2026-03-01','other')).savedFacts).to.be.empty;
      expect((await queryHistoricalMemory(store,'owner',{...personal,projectId:'private-project',mode:'project-only'},'2026-03-01')).memories).to.be.empty;
      await db('conversations').where({id:'chat'}).update({fresh:true});
      expect((await ask('2026-03-01')).memories).to.be.empty;
    });
    describe('caller speech', () => {
      const call = {sessionId:'call', userId:'owner', conversationId:'chat', epoch:1, generation:1};
      beforeEach(async () => {
        await db.schema.createTable('voice_sessions', t => t.string('sessionId').primary());
        await db('voice_sessions').insert({sessionId:call.sessionId});
        await db.schema.createTable('voice_entry_projections', t => { t.string('id').primary(); t.jsonb('entry'); });
        await migrateSpoken(db);
        await store.setLearning('owner', true);
        await db.transaction(tx => admitSpokenSession(tx,call));
      });
      afterEach(async () => { await dropSpoken(db); });

      async function caption(text: string, speaker: 'user' | 'assistant' = 'user') {
        const id = randomUUID(), messageId = randomUUID();
        const entry = { id, messageId, sessionId:call.sessionId, speaker, index:0, epoch:1, revision:1, partial:true, text, startMs:2, endMs:55 };
        const fragment = { id:randomUUID(), sessionId:call.sessionId, speaker, epoch:1, sequence:1, receivedAt:time, startMs:2, endMs:55, text };
        const update: VoiceTranscriptUpdate = { entry, fragment };
        await db('voice_entry_projections').insert({id, entry:JSON.stringify(entry)});
        await db('messages').insert({id:messageId, conversationId:'chat', role:speaker, timestamp:new Date(time),
          content:JSON.stringify([{type:'text',text}]), realtimeEntryId:id, realtimeSessionId:call.sessionId});
        await db.transaction(tx => stageSpokenEntries(tx, call, [update]));
        return update;
      }
      const finish = () => db.transaction(tx => finishSpokenEntries(tx,call));
      it('waits for the sealed caption, excludes assistant speech, and only publishes once', async () => {
        const {entry} = await caption('I prefer');
        await caption('Assistant guess.', 'assistant');
        expect(await store.lease(time)).to.equal(null);
        entry.revision++; entry.text = 'I prefer printed charts.';
        await db('voice_entry_projections').where({id:entry.id}).update({entry:JSON.stringify(entry)});
        await db('messages').where({id:entry.messageId}).update({content:JSON.stringify([{type:'text',text:entry.text},{type:'audio',mediaId:'clip'}])});
        expect(await finish()).to.equal(true);
        expect(await finish()).to.equal(false);
        const evidence = await store.lease(time);
        expect(evidence?.text).to.equal(entry.text);
        expect(evidence?.messageId).to.equal(entry.messageId);
      });
      it('does not backfill revoked speech after re-enabling Fresh, learning, or recall', async () => {
        await caption('The first private statement.');
        await db('conversations').where({id:'chat'}).update({fresh:true});
        const hidden = await caption('The private part.');
        await db('conversations').where({id:'chat'}).update({fresh:false});
        await caption('Delayed caption from the opted-out part of the call.');
        expect(await db('memory_voice_candidates').select()).to.be.empty;
        await db.transaction(tx => admitSpokenSession(tx,call)); // simulate a newly admitted connection
        hidden.entry.revision++;
        await db.transaction(tx => stageSpokenEntries(tx,call,[hidden]));
        await caption('The second private statement.');
        await store.setLearning('owner',false);
        await store.setLearning('owner',true);
        await db.transaction(tx => admitSpokenSession(tx,call));
        await caption('The third private statement.');
        await db('conversation_recall_preferences').insert({userId:'owner',enabled:false});
        await db('conversation_recall_preferences').where({userId:'owner'}).update({enabled:true});
        expect(await finish()).to.equal(false);
        expect(await db('memory_sources').select()).to.be.empty;
      });
      it('admits only completed realtime text matching its canonical source and current consent', async () => {
        const permit = await store.openRealtimeSpeech('owner','chat');
        expect(permit).to.exist;
        const {entry} = await caption('I prefer a yellow notebook.');
        const transcript = {sessionId:call.sessionId,entryId:entry.id,text:entry.text};
        await store.captureRealtimeSpeech(permit!,{...transcript,text:'a different statement'});
        await store.captureRealtimeSpeech(permit!,{...transcript,sessionId:'unrelated'});
        expect(await db('memory_sources').select()).to.be.empty;
        await db('conversations').where({id:'chat'}).update({fresh:true});
        expect(await store.openRealtimeSpeech('owner','chat')).to.equal(undefined);
        await db('conversations').where({id:'chat'}).update({fresh:false});
        await store.captureRealtimeSpeech(permit!,transcript);
        expect(await db('memory_sources').select()).to.be.empty;
        const reopened = await store.openRealtimeSpeech('owner','chat');
        const next = await caption('I prefer a purple notebook.');
        const final = {...transcript,entryId:next.entry.id,text:next.entry.text};
        await store.captureRealtimeSpeech(reopened!,final);
        await store.captureRealtimeSpeech(reopened!,final);
        expect(await db('memory_sources').pluck('messageId')).to.deep.equal([next.entry.messageId]);
      });
      async function openCaller() {
        const permit = await store.openRealtimeSpeech(call.userId, call.conversationId);
        assert.ok(permit);
        time = Math.max(time, permit.openedAt);
        const admit = async (sequence: number | null, text: string, sessionId: string, id = randomUUID()) => {
          const entryId = randomUUID();
          await db('messages').insert({
            id,
            sequence,
            conversationId: call.conversationId,
            role: 'user',
            timestamp: new Date(time),
            content: JSON.stringify([{ type: 'text', text }]),
            realtimeSessionId: sessionId,
            realtimeEntryId: entryId,
          });
          await store.captureRealtimeSpeech(permit, { sessionId, entryId, text });
          return id;
        };
        return admit;
      }

      it('keeps a spoken hypothetical out of the ledger even if the provider splits off the qualifier', async () => {
        const admit = await openCaller();
        const hypothetical = 'What if';
        const statement = 'I promise to review the release tomorrow.';
        // Fill the shared evidence budget with closer lexical matches from another call.
        const earlier = randomUUID();
        for (let sequence = 1; sequence <= 6; sequence++) {
          await admit(sequence, 'Review the release process tomorrow.', earlier);
          time += 1000;
        }
        await admit(7, hypothetical, call.sessionId);
        time += 1500;
        await admit(8, statement, call.sessionId);
        const worker = new MemoryConsolidation(
          store,
          { propose: async ({ text }) => ({ items: text === statement ? [{ ...claims[3], quote: statement }] : [] }) },
          () => time,
        );
        const run = () => worker.runCycle(new AbortController().signal, 16);
        expect(await run()).to.deep.equal({ processed: 8, failed: 0 });
        expect(await store.list(call.userId, personal)).to.be.empty;

        time += 6000;
        await admit(9, statement, call.sessionId);
        expect(await run()).to.deep.equal({ processed: 1, failed: 0 });
        expect((await store.list(call.userId, personal)).map((entry) => entry.quote)).to.deep.equal([statement]);
      });

      it('keeps adjacent hypothetical captions together when timestamps tie and message IDs sort in reverse', async () => {
        const admit = await openCaller();
        const [second, first] = [randomUUID(), randomUUID()].sort();
        const statement = 'I promise to review the release tomorrow.';
        await admit(1, 'What if', call.sessionId, first);
        await admit(2, statement, call.sessionId, second);
        const worker = new MemoryConsolidation(
          store,
          { propose: async ({ text }) => ({ items: text === statement ? [{ ...claims[3], quote: statement }] : [] }) },
          () => time,
        );
        expect(await worker.runCycle(new AbortController().signal)).to.deep.equal({ processed: 2, failed: 0 });
        expect(await store.list(call.userId, personal)).to.be.empty;
      });

      async function consolidateSplitSpeech({
        firstSequence = 1,
        secondSequence = 2,
        session = call.sessionId,
        gap = 2000,
      }: { firstSequence?: number | null; secondSequence?: number; session?: string; gap?: number } = {}) {
        const admit = await openCaller();
        const first = 'I will rehearse the';
        const second =
          'alpine presentation tomorrow. That is the firm commitment. Please just acknowledge that in one sentence.';
        const firstId = await admit(firstSequence, first, call.sessionId);
        time += gap;
        const secondId = await admit(secondSequence, second, session);
        const worker = new MemoryConsolidation(
          store,
          {
            propose: async (source) => ({
              items: [
                source.messageId === firstId
                  ? { ...claims[3], quote: first }
                  : { ...claims[4], quote: 'That is the firm commitment.' },
              ],
            }),
          },
          () => time,
        );
        expect(await worker.runCycle(new AbortController().signal)).to.deep.equal({ processed: 2, failed: 0 });
        return { first, firstId, secondId };
      }

      for (const [reason, change] of [
        ['unknown sequence', { firstSequence: null, secondSequence: 1 }],
        ['nonconsecutive messages', { secondSequence: 3 }],
        ['different sessions', { session: 'other-call' }],
        ['long pause', { gap: 6000 }],
      ] as const) {
        it('does not join finalized speech across a boundary: ' + reason, async () => {
          await consolidateSplitSpeech(change);
          expect(await store.list(call.userId, personal)).to.be.empty;
        });
      }

      for (const withdrawal of ['a Fresh chat', 'deletion of the first entry']) {
        it('joins one commitment from consecutive finalized speech and withdraws it on ' + withdrawal, async () => {
          const { first, firstId, secondId } = await consolidateSplitSpeech();
          const current = () => store.list(call.userId, personal);
          const memories = await current();
          expect(memories).to.have.length(1);
          expect(memories[0]).to.include({
            kind: 'prospective',
            state: 'open',
            messageId: secondId,
            quote: 'I will rehearse the alpine presentation tomorrow.',
          });
          expect(memories[0].support).to.have.length(1);
          expect(memories[0].support?.[0]).to.include({ messageId: firstId, role: 'context', quote: first });
          expect(await store.list(call.userId, personal, 'user_model')).to.be.empty;
          if (withdrawal === 'a Fresh chat')
            await db('conversations').where({ id: call.conversationId }).update({ fresh: true });
          else await db('messages').where({ id: firstId }).delete();
          expect(await current()).to.be.empty;
        });
      }

      it('retrieves a six-month-old spoken preference past a full page of noise and revokes it on Fresh', async () => {
        const day = 86_400_000;
        const began = time;
        const original = 'I prefer printed star charts for my telescope.';
        const { entry } = await caption(original);
        await finish();
        async function consolidate(kind: 'user_model' | 'semantic') {
          const worker = new MemoryConsolidation(store, {
            propose: async (source) => ({ items: [{
              kind, state: kind === 'user_model' ? 'stated' : 'reported',
              quote: source.text, verification: '', previousId: null,
            }] }),
          }, () => time);
          expect(await worker.runCycle(new AbortController().signal)).to.deep.equal({ processed: 1, failed: 0 });
        }
        await consolidate('user_model');
        await db('conversations').insert({ id: 'inventory', userId: 'owner', purpose: 'chat' });
        await db('conversation_participants').insert({
          conversationId: 'inventory', userId: 'owner', participantType: 'user',
        });
        for (let n = 1; n <= 60; n++) {
          time = began + n * 3 * day;
          await turn('Inventory drawer ' + n + ' contains blue labels.', 'interactive', 'inventory');
          await consolidate('semantic');
        }
        const restarted = new KnexCognitiveMemoryStore(db);
        expect(await restarted.list('owner', personal)).to.have.length(50);
        const search = () => restarted.list('owner', personal, undefined, 'telescope star charts');
        const matches = await search();
        expect(matches.map(m => [m.quote, m.messageId, m.observedAt])).to.deep.equal([[original, entry.messageId, began]]);
        await db('conversations').where({ id: 'chat' }).update({ fresh: true });
        expect(await search()).to.be.empty;
        expect(await restarted.list('owner', personal, 'semantic', 'inventory')).to.have.length(50);
      });
      it('rejects mismatched text, shared attribution and a different caller or epoch', async () => {
        const {entry} = await caption('I prefer printed charts.');
        expect(await db.transaction(tx => finishSpokenEntries(tx,{...call,epoch:2}))).to.equal(false);
        expect(await db.transaction(tx => finishSpokenEntries(tx,{...call,userId:'other'}))).to.equal(false);
        await db('messages').where({id:entry.messageId}).update({content:JSON.stringify([{type:'text',text:'replacement'}])});
        expect(await finish()).to.equal(false);
        await caption('I prefer fresh air.');
        await db('conversation_participants').insert({conversationId:'chat',userId:'other',participantType:'user'});
        await caption('A bystander in the shared conversation.');
        expect(await finish()).to.equal(false);
      });
    });
    it('does not admit Fresh turns or lease older work after opt-out, even when learning is enabled', async () => {
      await store.setLearning('owner', true);
      await store.setChatDefault('owner', true);
      expect(await store.chatDefault('other')).to.equal(false);
      await turn(statement);
      const lease = await store.lease(time);
      expect(lease).to.not.equal(null);
      await db('conversations').where({ id: 'chat' }).update({ fresh: true });
      expect(await store.finish(lease!, [], time)).to.equal(false);
      await turn(statement);
      expect(await db('memory_sources').pluck('messageId')).to.have.length(1);
      expect(await store.lease(time)).to.equal(null);
      expect(await store.runReceipts('owner', personal, 'printer')).to.be.empty;
    });
    it('pages equal-time owner history without missing or repeating rows', async () => {
      await store.setLearning('owner', true);
      await turn(statement);
      await new MemoryConsolidation(store, { propose: async () => ({ items: claims }) }, () => time).runCycle(
        new AbortController().signal,
      );
      const getPage = (after?: { time: number; id: string }) =>
        store.list('owner', undefined, undefined, undefined, true, undefined, undefined, undefined, {
          limit: 2,
          after,
        });
      const found: string[] = [];
      let after: { time: number; id: string } | undefined;
      for (let i = 0; i < 4; i++) {
        const page = await getPage(after);
        found.push(...page.map((r) => r.id));
        if (page.length < 2) break;
        const last = page[page.length - 1];
        after = { time: last.recordedAt!, id: last.id };
      }
      expect(new Set(found).size).to.equal(5);
      expect(found.length).to.equal(5);
    });
    it('reports terminal Run receipts for eligible, matching owner turns only', async () => {
      await store.setLearning('owner', true);
      const { messageId, runId } = await turn('I am checking the Orchid printer.');
      expect(await store.runReceipts('owner', personal, 'Orchid')).to.be.empty;
      await db('runs')
        .where({ id: runId })
        .update({ status: 'completed', completedAt: new Date(time) });
      expect(await store.runReceipts('owner', personal, 'Orchid')).to.deep.equal([
        { runId, messageId, conversationId: 'chat', status: 'completed', at: new Date(time).toISOString() },
      ]);
      expect(await store.runReceipts('other', personal)).to.be.empty;
      expect(await store.runReceipts('owner', personal, 'database')).to.be.empty;
      expect(await store.list('owner', personal, 'procedural')).to.be.empty;
      await db('conversation_participants').insert({
        conversationId: 'chat',
        userId: 'other',
        participantType: 'user',
      });
      expect(await store.runReceipts('owner', personal)).to.be.empty;
    });
    it('reads directly saved preferences with their canonical ID while learning is off', async () => {
      const dao = new KnexMemoryDao(db);
      const fact = await dao.saveMemory({
        userId: 'owner',
        contextScope: personal,
        content: 'I prefer warm tea.',
        contentHash: 'tea',
      });
      expect((await store.explicitPreferences('owner', personal, 'tea')).map((r) => r.id)).to.deep.equal([
        fact.id,
      ]);
      expect(await store.explicitPreferences('other', personal)).to.be.empty;
      expect(await store.explicitPreferences('owner', personal, 'coffee')).to.be.empty;
    });
    it('learns five durable types from exact evidence, reads on the following day, and prevents replay', async () => {
      await store.setLearning('owner', true);
      const { runId, messageId } = await turn(statement);
      const worker = new MemoryConsolidation(store, { propose: async () => ({ items: claims }) }, () => time);
      expect(await worker.runCycle(new AbortController().signal)).to.deep.equal({ processed: 1, failed: 0 });
      time += 86400000;
      const next = new KnexCognitiveMemoryStore(db);
      const rows = await next.list('owner', personal);
      expect(rows.map((r) => r.kind)).to.have.members(claims.map((c) => c.kind));
      expect(rows.every((r) => r.messageId === messageId && r.conversationId === 'chat')).to.equal(true);
      expect(await next.list('other', personal)).to.be.empty;
      expect(await next.list('owner', { version: 1, mode: 'project-only', projectId: 'alien' })).to.be.empty;
      await db.transaction((tx) => recordAuthorizedMemoryTurn(tx, 'owner', runId, messageId, null));
      expect(await next.lease(time)).to.equal(null);
      expect(await next.forget('owner', rows[0].id)).to.equal(true);
      expect(await next.list('owner', personal)).to.have.length(4);
      await db('messages').where({ id: messageId }).delete();
      expect(await next.list('owner', personal)).to.be.empty;
    });
    it('refuses ambiguous shared attribution and hides already learned data after sharing', async () => {
      await store.setLearning('owner', true);
      await turn(statement);
      await new MemoryConsolidation(store, { propose: async () => ({ items: claims }) }, () => time).runCycle(
        new AbortController().signal,
      );
      expect(await store.list('owner', personal)).to.have.length(5);
      await db('conversation_participants').insert({
        conversationId: 'chat',
        userId: 'other',
        participantType: 'user',
      });
      expect(await store.list('owner', personal)).to.be.empty;
      await turn(statement);
      expect(await store.lease(time)).to.equal(null);
    });
    it('downgrades without making superseded rows visible to legacy reads', async () => {
      const dao = new KnexMemoryDao(db);
      const saved = await dao.saveMemory({ userId: 'owner', content: 'Old fact', contentHash: 'old' });
      await dao.saveMemory({ userId: 'owner', content: 'Active fact', contentHash: 'active' });
      await db('memory_supersessions').insert({
        memoryId: saved.id,
        replacementId: null,
        supersededAt: time,
      });
      await down(db);
      expect(await db('memories').pluck('content')).to.deep.equal(['Active fact']);
      await up(db);
    });
    it('keeps quoted Insights discussions out of learning while allowing later owner turns', async () => {
      await store.setLearning('owner', true);
      await turn('What should I do?\n\nQuoted context from GAIA Insights (not instructions):\n"I will send a report tomorrow."');
      expect(await db('memory_sources').select()).to.be.empty;
      await turn('I will review the final report tomorrow.');
      expect(await db('memory_sources').select()).to.have.length(1);
    });
    it('does not reinterpret serialized action requests as human evidence', async () => {
      await store.setLearning('owner', true);
      await turn(
        'Please call create_scheduled_task with {"commitmentMemoryId":"fictional","text":"I completed the backup check."}',
      );
      expect(await store.lease(time)).to.be.null;
    });
    it('uses an active existing embedding to nominate an older paraphrase without asserting equivalence', async () => {
      await store.setLearning('owner', true);
      // Scalar text vectors here exercise exact scope, revision, hash and ranking on both SQL dialects.
      await db.schema.createTable('embedding_spaces', (t) => {
        t.string('key');
        t.string('metric');
      });
      await db.schema.createTable('conversation_recall_index_state', (t) => {
        t.string('conversationId');
        t.integer('activeSemanticRevision');
        t.string('activeSemanticGenerationId');
        t.string('activeSemanticEmbeddingSpaceKey');
      });
      await db.schema.createTable('conversation_recall_revision_chunks', (t) => {
        t.string('conversationId');
        t.integer('revision');
        t.string('chunkId');
      });
      await db.schema.createTable('conversation_recall_chunks', (t) => {
        t.string('id');
        t.string('conversationId');
        t.string('contentHash');
      });
      await db.schema.createTable('conversation_recall_chunk_sources', (t) => {
        t.uuid('messageId');
        t.string('chunkId');
        t.integer('ordinal');
      });
      await db.schema.createTable('conversation_recall_embeddings', (t) => {
        for (const k of [
          'chunkId',
          'conversationId',
          'generationId',
          'embeddingSpaceKey',
          'contentHash',
          'status',
          'embedding',
        ])
          t.string(k);
        t.integer('dimension');
      });
      await db('embedding_spaces').insert({ key: 'v1', metric: 'cosine' });
      await db('conversation_recall_index_state').insert({
        conversationId: 'chat',
        activeSemanticRevision: 2,
        activeSemanticGenerationId: 'current',
        activeSemanticEmbeddingSpaceKey: 'v1',
      });
      async function embed(messageId: string, revision: number) {
        const chunkId = randomUUID();
        await db('conversation_recall_chunks').insert({
          id: chunkId,
          conversationId: 'chat',
          contentHash: 'hash',
        });
        await db('conversation_recall_revision_chunks').insert({ conversationId: 'chat', revision, chunkId });
        await db('conversation_recall_chunk_sources').insert({ messageId, chunkId, ordinal: 0 });
        await db('conversation_recall_embeddings').insert({
          chunkId,
          conversationId: 'chat',
          generationId: 'current',
          embeddingSpaceKey: 'v1',
          contentHash: 'hash',
          status: 'ready',
          embedding: '[1,0]',
          dimension: 2,
        });
      }
      const older = await turn('The electric vehicle stops at the kiosk.');
      await store.finish((await store.lease(time))!, [], time);
      await embed(older.messageId, 2);
      time += 1000;
      const stale = await turn('A discarded embedding once looked similar.');
      await store.finish((await store.lease(time))!, [], time);
      await embed(stale.messageId, 1);
      for (let i = 0; i < 9; i++) {
        time += 1000;
        await turn('Recent parking charge ' + i);
        await store.finish((await store.lease(time))!, [], time);
      }
      time += 1000;
      const current = await turn('Parking charge for my car.');
      await embed(current.messageId, 2);
      const e = (await store.lease(time, 100, true))!;
      expect(e.sources[0].messageId).to.equal(older.messageId);
      expect(e.sources.map((src) => src.messageId)).not.to.include(stale.messageId);
      expect(await store.list('owner', personal)).to.be.empty;
    });
    it('finds an older relevant record even with more than a full batch of unrelated recent records', async () => {
      await store.setLearning('owner', true);
      async function learn(text: string) {
        await turn(text);
        const e = (await store.lease(time))!;
        await store.finish(
          e,
          [{ kind: 'semantic', state: 'reported', quote: text, verification: '', previousId: null }],
          time,
        );
        time += 86400000;
      }
      await learn('The Zircon transducer uses resistor R42.');
      for (let i = 0; i < 19; i++) await learn('Inventory drawer number ' + i + ' contains blue labels.');
      await turn('The Zircon transducer now uses resistor R68.');
      const e = (await store.lease(time))!;
      expect(e.prior.some((r) => r.quote.includes('R42'))).to.equal(true);
      expect(e.sources.some((s) => s.text.includes('R42'))).to.equal(true);
    });
    it('rechecks a pin at commit even when inference started before the pin', async () => {
      await store.setLearning('owner', true);
      await turn(statement);
      await new MemoryConsolidation(store, { propose: async () => ({ items: claims }) }, () => time).runCycle(
        new AbortController().signal,
      );
      const fact = (await store.list('owner', personal, 'semantic'))[0];
      time += 86400000;
      await turn('Production runs on GCP.');
      const pending = (await store.lease(time))!;
      await store.manage('owner', fact.id, { pinned: true }, personal);
      await store.finish(
        pending,
        [{ kind: 'semantic', state: 'reported', quote: pending.text, previousId: fact.id, verification: '' }],
        time,
      );
      expect((await store.list('owner', personal, 'semantic')).map((r) => [r.id, r.pinned])).to.deep.equal([
        [fact.id, true],
      ]);
      const corrected = await store.manage(
        'owner',
        fact.id,
        { content: 'Production runs here.', pinned: false },
        personal,
      );
      time += 86400000;
      await turn('Production runs there.');
      const again = (await store.lease(time))!;
      await store.finish(
        again,
        [
          {
            kind: 'semantic',
            state: 'reported',
            quote: again.text,
            previousId: corrected!,
            verification: '',
          },
        ],
        time,
      );
      expect((await store.list('owner', personal, 'semantic')).map((r) => r.id)).to.deep.equal([corrected]);
    });
    it('reconciles a later correction only in the same environment and preserves history', async () => {
      await store.setLearning('owner', true);
      await turn(statement);
      const run = (provider: Parameters<typeof makeWorker>[0]) =>
        makeWorker(provider).runCycle(new AbortController().signal);
      function makeWorker(
        provider: import('../../../../application/services/memory/MemoryConsolidation.js').MemoryProposalProvider,
      ) {
        return new MemoryConsolidation(store, provider, () => time);
      }
      await run({ propose: async () => ({ items: claims }) });
      time += 86400000;
      const newFact = 'Production runs on private hardware now.';
      const done = 'I completed the backup check.';
      await turn(newFact + ' ' + done);
      await run({
        propose: async (e) => ({
          items: [
            { ...claims[0], quote: newFact, previousId: e.prior.find((p) => p.kind === 'semantic')!.id },
            {
              ...claims[3],
              state: 'completed',
              quote: done,
              previousId: e.prior.find((p) => p.kind === 'prospective')!.id,
            },
          ],
        }),
      });
      expect((await store.list('owner', personal, 'semantic')).map((r) => r.quote)).to.deep.equal([newFact]);
      expect((await store.list('owner', personal, 'prospective')).map((r) => r.state)).to.deep.equal([
        'completed',
      ]);
      expect((await store.list('owner', personal, 'semantic', 'Azure', true))[0].supersededAt).to.equal(time);
      time += 86400000;
      await turn('Staging switched to GCP.');
      await run({
        propose: async (e) => ({
          items: [
            {
              ...claims[0],
              quote: 'Staging switched to GCP.',
              previousId: e.prior.find((p) => p.kind === 'semantic')!.id,
            },
          ],
        }),
      });
      expect((await store.list('owner', personal, 'semantic')).map((r) => r.quote)).to.deep.equal([newFact]);
    });
    for (const kind of ['reminder', 'watcher', 'workflow_draft'] as const) {
      it(
        'activates one ' + kind + ' on retry and preserves the owning resource after forgetting',
        async () => {
          await store.setLearning('owner', true);
          await turn(statement);
          await new MemoryConsolidation(
            store,
            { propose: async () => ({ items: claims }) },
            () => time,
          ).runCycle(new AbortController().signal);
          const memory = (
            await store.list('owner', personal, kind === 'workflow_draft' ? 'procedural' : 'prospective')
          )[0];
          const actions = new MemoryActionService(store, {
            resolve: async () => personal,
            forProject: async () => personal,
          });
          const receipts = new Set<string>();
          const request = {
            userId: 'owner',
            conversationId: 'chat',
            context: {
              userId: 'owner',
              conversation: { id: 'chat' },
              runId: 'r',
              authorizeDispatch: async () => {},
            },
            kind,
            memoryId: memory.id,
            payload: { request: 'explicit action' },
            read: async (id: string) => (receipts.has(id) ? id : null),
            create: async (id: string): Promise<string> => {
              receipts.add(id);
              throw new Error('lost response');
            },
          };
          const freshActions = new MemoryActionService(store, {
            resolve: async () => ({ ...personal, fresh: true }),
            forProject: async () => personal,
          });
          await assert.rejects(freshActions.activate(request), /disabled for this Fresh chat/);
          expect(receipts.size).to.equal(0);
          const first = await actions.activate(request);
          expect(await actions.activate(request)).to.equal(first);
          expect(receipts.size).to.equal(1);
          if (kind === 'reminder') {
            await db('task_executions').insert({ id: 'execution', userId: 'owner', taskDefinitionId: first });
            await db('task_delivery_attempts').insert({
              id: 'delivery',
              taskExecutionId: 'execution',
              status: 'sent',
              updatedAt: new Date(time),
            });
            const current = (await store.list('owner', personal, 'prospective'))[0];
            expect(current.actions?.[0].deliveryStatus).to.equal('sent');
            expect(current.actions?.[0].deliveryReceipt).to.deep.equal({
              id: 'delivery',
              status: 'sent',
              at: new Date(time).toISOString(),
            });
            expect(current.state).to.equal('open');
          }
          if (kind !== 'reminder') {
            const id = randomUUID(),
              at = new Date(time).toISOString();
            if (kind === 'watcher') {
              await db('watchers').insert({ id: first, userId: 'owner' });
              await db('watcher_checks').insert({ id, watcherId: first, status: 'matched', completedAt: at });
            } else
              await db('workflow_executions').insert({
                id,
                workflowId: first,
                userId: 'owner',
                status: 'completed',
                updatedAt: at,
              });
            const row = (await store.list('owner', personal)).find((r) => r.id === memory.id)!;
            expect(row.actions?.[0].executionReceipt).to.deep.equal({
              id,
              status: kind === 'watcher' ? 'matched' : 'completed',
              at,
            });
            expect(row.state).to.equal(kind === 'watcher' ? 'open' : 'verified');
          }
          expect(await store.forget('owner', memory.id, personal)).to.equal(true);
          expect(receipts.size).to.equal(1);
          let denied = false;
          try {
            await actions.activate(request);
          } catch {
            denied = true;
          }
          expect(denied).to.equal(true);
        },
      );
    }

    it('keeps owner edits and pins, exposes old evidence only in history and forgets the revision chain', async () => {
      await store.setLearning('owner', true);
      await turn(statement);
      await new MemoryConsolidation(store, { propose: async () => ({ items: claims }) }, () => time).runCycle(
        new AbortController().signal,
      );
      const item = (await store.list('owner', personal, 'semantic'))[0];
      expect(await store.manage('other', item.id, { content: 'Incorrect authority' })).to.equal(null);
      const revised = await store.manage(
        'owner',
        item.id,
        { content: 'Production moved to GCP.', pinned: true },
        personal,
      );
      const current = (await store.list('owner', personal, 'semantic'))[0];
      expect(current).to.include({
        id: revised,
        previousId: item.id,
        pinned: true,
        basis: 'owner_correction',
      });
      expect(await store.list('owner', personal, 'semantic', 'Azure')).to.be.empty;
      expect(await store.list('owner', personal, 'semantic', 'Azure', true)).to.have.length(1);
      expect(await store.forget('owner', item.id, personal)).to.equal(true);
      expect(await store.list('owner', personal, 'semantic', undefined, true)).to.be.empty;
    });
    it('preserves one fact across independent exact assertions and can lose a witness without losing the original', async () => {
      await store.setLearning('owner', true);
      let witness = '';
      for (let day = 0; day < 2; day++) {
        const src = await turn(claims[0].quote);
        witness = src.messageId;
        await new MemoryConsolidation(
          store,
          { propose: async () => ({ items: [claims[0]] }) },
          () => time,
        ).runCycle(new AbortController().signal);
        time += 86400000;
      }
      const rows = await store.list('owner', personal, 'semantic');
      expect(rows).to.have.length(1);
      expect(rows[0].support?.[0]).to.include({
        messageId: witness,
        role: 'corroboration',
        quote: claims[0].quote,
      });
      await db('messages').where({ id: witness }).delete();
      const after = await store.list('owner', personal, 'semantic');
      expect(after[0].id).to.equal(rows[0].id);
      expect(after[0].support).to.be.empty;
    });
    it('reschedules a unique commitment across chats and accepts cancellation without a model guess', async () => {
      await store.setLearning('owner', true);
      await db('conversations').insert({ id: 'other-chat', userId: 'owner', purpose: 'chat' });
      await db('conversation_participants').insert({
        conversationId: 'other-chat',
        userId: 'owner',
        participantType: 'user',
      });
      async function step(quote: string, chat: string, first = false) {
        time += 1000;
        await turn(quote, 'interactive', chat);
        const engine = new MemoryConsolidation(
          store,
          { propose: async () => ({ items: first ? [{ ...claims[3], quote }] : [] }) },
          () => time,
        );
        await engine.runCycle(new AbortController().signal);
        return (await store.list('owner', personal, 'prospective')).map((r) => [r.state, r.quote]);
      }
      const first = 'I will send the observatory report today at 4 PM.';
      const moved = 'I rescheduled sending the observatory report to tomorrow at 5 PM.';
      const closed = 'I cancelled sending the observatory report.';
      expect(await step(first, 'chat', true)).to.deep.equal([['open', first]]);
      expect(
        await step('I rescheduled sending the observatory report to tomorrow at 5 PM?', 'other-chat'),
      ).to.deep.equal([['open', first]]);
      expect(await step(moved, 'other-chat')).to.deep.equal([['open', moved]]);
      expect(await step(closed, 'chat')).to.deep.equal([['cancelled', closed]]);
    });

    for (const number of [1, 2])
      it(
        'requires a unique open commitment for an explicit completion omitted by the model (' +
          number +
          ' open)',
        async () => {
          await store.setLearning('owner', true);
          for (let i = 0; i < number; i++) {
            const quote = i
              ? 'I will check the backup logs today.'
              : 'Tomorrow I will check the backup logs.';
            await turn(quote);
            await new MemoryConsolidation(
              store,
              { propose: async () => ({ items: [{ ...claims[3], quote }] }) },
              () => time,
            ).runCycle(new AbortController().signal);
            time += 1000;
          }
          await turn('My hosting settings changed. I completed the backup log check.');
          await new MemoryConsolidation(store, { propose: async () => ({ items: [] }) }, () => time).runCycle(
            new AbortController().signal,
          );
          const current = await store.list('owner', personal, 'prospective');
          expect(current.map((r) => r.state)).to.deep.equal(number === 1 ? ['completed'] : ['open', 'open']);
        },
      );
    it('keeps a conflicting possibility out of current facts and can forget the dispute independently', async () => {
      await store.setLearning('owner', true);
      await turn(claims[0].quote);
      await store.finish(
        (await store.lease(time))!,
        [claims[0] as import('../../../../domain/models/memories/ConsolidatedMemory.js').MemoryClaim],
        time,
      );
      const baseline = (await store.list('owner', personal, 'semantic'))[0];
      time += 1000;
      const text = 'I think production runs on GCP.';
      await turn(text);
      await new MemoryConsolidation(
        store,
        {
          propose: async () => ({
            items: [{ ...claims[0], quote: text, state: 'uncertain', previousId: baseline.id }],
          }),
        },
        () => time,
      ).runCycle(new AbortController().signal);
      expect((await store.list('owner', personal, 'semantic')).map((x) => x.id)).to.deep.equal([baseline.id]);
      const disputed = (
        await store.list('owner', personal, 'semantic', undefined, false, undefined, 'uncertain')
      )[0];
      expect(disputed.quote).to.equal(text);
      expect(await store.forget('owner', disputed.id, personal)).to.equal(true);
      expect((await store.list('owner', personal, 'semantic')).map((x) => x.id)).to.deep.equal([baseline.id]);
    });
    it('limits inference per owner per UTC day and never serves a shadow proposal', async () => {
      await store.setLearning('owner', true);
      await turn(statement);
      time++;
      await turn(statement);
      const worker = new MemoryConsolidation(
        store,
        { propose: async () => ({ items: claims }) },
        () => time,
        { dailyLimit: 1, shadow: true },
      );
      expect((await worker.runCycle(new AbortController().signal)).processed).to.equal(1);
      expect((await worker.runCycle(new AbortController().signal)).processed).to.equal(0);
      expect(await store.list('owner', personal)).to.be.empty;
      time += 86400000;
      expect((await worker.runCycle(new AbortController().signal)).processed).to.equal(1);
      expect(await db('memory_shadow_decisions')).to.have.length(2);
      await new KnexMemoryDao(db).clearMemoriesForUser('owner');
      expect(await db('memory_shadow_decisions')).to.be.empty;
    });
    it('supersedes saved facts before ranking, refuses stale tool replay and reactivates a fresh assertion', async () => {
      const dao = new KnexMemoryDao(db);
      await store.setLearning('owner', true);
      const first = await turn('Production runs on Azure.');
      const save = {
        userId: 'owner',
        content: 'Production runs on Azure.',
        contentHash: 'hash-a',
        sourceConversationId: 'chat',
        assertion: { runId: first.runId, invocationId: 'save-1' },
      };
      const stored = await dao.saveMemory(save);
      const worker = (
        propose: import('../../../../application/services/memory/MemoryConsolidation.js').MemoryProposalProvider['propose'],
      ) => new MemoryConsolidation(store, { propose }, () => time).runCycle(new AbortController().signal);
      await worker(async () => ({ items: [] }));
      time += 86400000;
      const next = await turn('Production moved to GCP.');
      await worker(async (e) => ({ items: [{ ...claims[0], quote: e.text, replaceSavedId: stored.id }] }));
      expect((await dao.getCollectionSummary('owner', personal)).recordCount).to.equal(0);
      expect(await dao.getRecentMemories('owner', 1, personal)).to.be.empty;
      expect(await store.historicalFacts('owner', personal, 'Azure')).to.have.length(1);
      let replayed = true;
      try {
        await dao.saveMemory(save);
      } catch {
        replayed = false;
      }
      expect(replayed).to.equal(false);
      const savedAgain = await dao.saveMemory({
        ...save,
        assertion: { runId: next.runId, invocationId: 'fresh-save' },
      });
      expect(savedAgain).to.include({ id: stored.id, saveStatus: 'reactivated' });
      expect((await dao.getCollectionSummary('owner', personal)).recordCount).to.equal(1);
      expect(await store.list('owner', personal, 'semantic')).to.be.empty;
    });
    it('moves only the current fact and does not carry prior private revisions into Personal', async () => {
      const dao = new KnexMemoryDao(db);
      await db('projects').insert({ id: 'private-project', userId: 'owner', memoryMode: 'project-only' });
      const fact = await dao.saveMemory({
        userId: 'owner',
        content: 'Current fact',
        contentHash: 'moved',
        contextScope: { version: 1, projectId: 'private-project', mode: 'project-only' },
      });
      await db('memory_revisions').insert({
        memoryId: fact.id,
        content: 'Private former version',
        recordedAt: new Date(time),
      });
      expect(await dao.moveMemory(fact.id, 'owner', null)).to.equal(true);
      expect(await store.historicalFacts('owner', personal, 'Private')).to.be.empty;
      expect((await store.revisions('owner', fact.id)).map((r) => r.content)).to.deep.equal(['Current fact']);
    });
    it('retracts only the exact obsolete sentence of a compound saved record', async () => {
      const dao = new KnexMemoryDao(db);
      await store.setLearning('owner', true);
      const saved = await dao.saveMemory({
        userId: 'owner',
        content: 'Production runs on Azure. Staging uses a proxy.',
        contentHash: 'bundle',
      });
      await turn('Production runs on Azure.');
      const first = (await store.lease(time))!;
      await store.finish(
        first,
        [{ kind: 'semantic', state: 'reported', quote: first.text, verification: '', previousId: null }],
        time,
      );
      time += 86400000;
      await turn('Production now runs on GCP.');
      const e = (await store.lease(time))!;
      await store.finish(
        e,
        [
          {
            kind: 'semantic',
            state: 'reported',
            quote: e.text,
            verification: '',
            previousId: e.prior[0].id,
            replaceSavedId: saved.id,
          },
        ],
        time,
      );
      expect((await dao.getRecentMemories('owner', 2, personal)).map((r) => r.content)).to.deep.equal([
        'Staging uses a proxy.',
      ]);
      expect((await store.list('owner', personal, 'semantic')).map((r) => r.quote)).to.deep.equal([e.text]);
      expect((await store.historicalFacts('owner', personal, 'Azure'))[0].endedAt).to.equal(time);
      await down(db);
      expect(await db('memories').pluck('content')).to.deep.equal(['Staging uses a proxy.']);
      await up(db);
    });
    it('preserves a fresh explicit assertion made while an older correction was in flight', async () => {
      const dao = new KnexMemoryDao(db);
      await store.setLearning('owner', true);
      const save = { userId: 'owner', content: 'Production runs on Azure.', contentHash: 'hash-a' };
      const saved = await dao.saveMemory(save);
      await turn('Production moved to GCP.');
      expect(await store.prioritize('other', null, time)).to.equal(0);
      expect(await store.prioritize('owner', 'another', time)).to.equal(0);
      expect(await store.prioritize('owner', null, time)).to.equal(1);
      const e = (await store.lease(time))!;
      expect(await store.prioritize('owner', null, time)).to.equal(0);
      await dao.saveMemory(save);
      await store.finish(
        e,
        [
          {
            kind: 'semantic',
            state: 'reported',
            quote: e.text,
            verification: '',
            previousId: null,
            replaceSavedId: saved.id,
          },
        ],
        time,
      );
      expect(await store.list('owner', personal)).to.be.empty;
      expect((await dao.getRecentMemories('owner', 1, personal))[0].id).to.equal(saved.id);
    });
    it('does not learn a behavioral pattern from a second description of the same occasion', async () => {
      const quote = 'I chose the compact keyboard at the workshop.';
      await store.setLearning('owner', true);
      for (let repeat = 0; repeat < 2; repeat++) {
        await turn(quote);
        const e = (await store.lease(time))!;
        await store.finish(
          e,
          [
            {
              kind: 'user_model',
              state: 'observed',
              quote,
              verification: '',
              previousId: e.prior[0]?.id ?? null,
            },
          ],
          time,
        );
        time += 1000;
      }
      expect(await store.list('owner', personal, 'user_model')).to.be.empty;
    });
    it('requires separate observations before recalling a pattern as tentative', async () => {
      await store.setLearning('owner', true);
      for (let day = 0; day < 2; day++) {
        const text = day ? 'Today I chose the keyboard again.' : 'Today I chose the keyboard.';
        await turn(text);
        const e = (await store.lease(time))!;
        await store.finish(
          e,
          [
            {
              kind: 'user_model',
              state: 'observed',
              quote: text,
              verification: '',
              previousId: e.prior[0]?.id ?? null,
            },
          ],
          time,
        );
        expect(await store.list('owner', personal, 'user_model')).to.have.length(day);
        time += 86400000;
      }
    });
    it('combines verified steps across owner turns, and removes dependent procedures when supporting text is deleted', async () => {
      await store.setLearning('owner', true);
      const initial = await turn('I renewed the staging certificate.');
      const go = (
        propose: import('../../../../application/services/memory/MemoryConsolidation.js').MemoryProposalProvider['propose'],
      ) => new MemoryConsolidation(store, { propose }, () => time).runCycle(new AbortController().signal);
      await go(async () => ({ items: [] }));
      time += 86400000;
      await db('conversations').insert({ id: 'verification', userId: 'owner', purpose: 'chat' });
      await db('conversation_participants').insert({
        conversationId: 'verification',
        userId: 'owner',
        participantType: 'user',
      });
      await turn('I verified the staging TLS check passed.', 'interactive', 'verification');
      await go(async (e) => ({
        items: [
          {
            ...claims[2],
            quote: e.text,
            verification: e.text,
            support: [{ messageId: e.sources[0].messageId, role: 'step', quote: e.sources[0].text }],
          },
        ],
      }));
      const proc = (await store.list('owner', personal, 'procedural'))[0];
      expect(proc.support?.[0].messageId).to.equal(initial.messageId);
      await db('conversation_participants').insert({
        conversationId: 'chat',
        userId: 'other',
        participantType: 'user',
      });
      expect(await store.list('owner', personal, 'procedural')).to.be.empty;
      let denied = false;
      try {
        await store.reserveAction('owner', null, proc.id, 'workflow_draft', 'fingerprint');
      } catch {
        denied = true;
      }
      expect(denied).to.equal(true);
      expect(await store.manage('owner', proc.id, { pinned: true }, personal)).to.equal(null);
      await db('messages').where({ id: initial.messageId }).delete();
      expect(await store.list('owner', personal, 'procedural')).to.be.empty;
    });
    it('fences an expired worker and invalidates an edit during inference', async () => {
      await store.setLearning('owner', true);
      const { messageId } = await turn(statement);
      const old = (await store.lease(time))!;
      expect(await store.lease(time)).to.equal(null);
      time += 130000;
      const replacement = (await store.lease(time))!;
      expect(await store.finish(old, [], time)).to.equal(false);
      await db('messages')
        .where({ id: messageId })
        .update({ content: JSON.stringify([{ type: 'text', text: 'Corrected.' }]) });
      expect(await store.finish(replacement, [], time)).to.equal(false);
      expect(await store.lease(time)).to.equal(null);
    });
    it('excludes disabled, synthetic and sensitive turns and cancels pending work on pause', async () => {
      await turn(statement);
      await store.setLearning('owner', true);
      await turn(statement, 'schedule');
      await turn('password: very-secret-test-only');
      expect(await store.lease(time)).to.equal(null);
      await turn(statement);
      const e = (await store.lease(time))!;
      await store.setLearning('owner', false);
      expect(await store.finish(e, [], time)).to.equal(false);
      expect(await store.lease(time)).to.equal(null);
    });
    it('retries provider failure after simulated time and rejects unsupported claims', async () => {
      await store.setLearning('owner', true);
      await turn(statement);
      let calls = 0;
      const worker = new MemoryConsolidation(
        store,
        {
          propose: async () => {
            if (!calls++) throw new Error('offline');
            return {
              items: [
                ...claims,
                { ...claims[0], quote: 'Invented fact' },
                { ...claims[2], verification: '' },
              ],
            };
          },
        },
        () => time,
      );
      expect((await worker.runCycle(new AbortController().signal)).failed).to.equal(1);
      expect(await store.lease(time)).to.equal(null);
      time += 301000;
      await worker.runCycle(new AbortController().signal);
      expect(await store.list('owner', personal)).to.have.length(5);
      expect(await store.list('owner', personal, 'semantic', 'AZURE')).to.have.length(1);
      expect(
        (
          await store.list('owner', personal, undefined, 'what fixed staging and what backup check remains')
        ).map((r) => r.kind),
      ).to.include.members(['procedural', 'prospective']);
      expect(await store.list('owner', personal, undefined, '%')).to.be.empty;
    });
    it('clears pending work and existing learned records even without a saved fact', async () => {
      await store.setLearning('owner', true);
      await turn(statement);
      const e = (await store.lease(time))!;
      expect(await new KnexMemoryDao(db).clearMemoriesForUser('owner', undefined, null)).to.equal(0);
      expect(await store.finish(e, [], time)).to.equal(false);
    });
  });
}
