import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { KnexMessageDao } from './KnexMessageDao.js';
import { KnexMediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';
import { KnexConversationRecallMutationRecorder } from '../../repositories/conversation-recall/KnexConversationRecallMutationRecorder.js';
import { up as messagesUp } from '../../db/knex/migrations/messages/20250623010752_create_messages_table.js';
import { up as mediaUp } from '../../db/knex/migrations/media/20250623010922_create_media_table.js';
import { up as referencesUp } from '../../db/knex/migrations/media/20260809000100_create_media_references_table.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';

const logger = {
  debug() {},
  info() {},
  warn() {},
  error() {}
} as unknown as LoggerService;
const postgresPort = Number(process.env.GAIA_TEST_VOICE_PG_PORT ?? 0);

for (const client of ['better-sqlite3', ...(postgresPort ? ['pg'] : [])])
  describe(`Canonical message update atomicity (${client})`, function() {
    this.timeout(15_000);
    let db: Knex;
    let schema: string;
    let dao: KnexMessageDao;
    let messageId: string;
    let firstMediaId: string;
    let secondMediaId: string;
    const references = new KnexMediaReferenceRecorder();
    const recall = new KnexConversationRecallMutationRecorder();

    const image = (mediaId: string): Message['content'][number] => ({ type: 'image', mediaId });

    const originalContent = (): Message['content'] => [{ type: 'text', text: 'Initial caption' }, image(firstMediaId)];

    const rawState = async () => ({
      message: await db('messages').where({ id: messageId }).first(),
      references: await db('media_references').where({ ownerId: messageId }).orderBy('mediaId'),
      recall: await db('conversation_recall_index_state').where({ conversationId: 'conversation' }).first(),
    });

    beforeEach(async () => {
      schema = `message_update_${randomUUID().replaceAll('-', '')}`;
      db = client === 'pg' ? createKnex({
        client,
        searchPath: [schema],
        pool: { min: 0, max: 4 },
        connection: {
          host: '127.0.0.1',
          port: postgresPort,
          database: 'gaia_voice_acceptance',
          user: 'postgres',
          password: 'disposable_voice_test',
        }
      }) : createKnex({ client, connection: { filename: ':memory:' }, useNullAsDefault: true });

      if (client === 'pg')
        await db.raw('CREATE SCHEMA ??', [schema]);
      else
        await db.raw('PRAGMA foreign_keys=ON');

      await db.schema.createTable('users', table => table.string('id').primary());
      await db.schema.createTable('conversations', table => {
        table.string('id').primary();
        table.string('purpose').notNullable().defaultTo('chat');
      });
      await db('conversations').insert({ id: 'conversation' });
      await messagesUp(db);
      await mediaUp(db);
      await referencesUp(db);
      // Indexing/search workers are outside this fixture.
      await db.schema.createTable('conversation_recall_index_state', table => {
        table.string('conversationId').primary();
        table.bigInteger('desiredRevision');
        table.integer('dirtyFromSequence');
        table.boolean('fullRebuildRequired');
        table.integer('chunkerVersion');
        table.integer('projectionSchemaVersion');
        table.integer('extractionPolicyVersion');
        table.integer('attemptCount');
        table.timestamp('nextAttemptAt');
        table.string('lastErrorCode');
        table.timestamp('createdAt');
        table.timestamp('updatedAt');
      });
      await db('users').insert({ id: 'owner' });

      messageId = randomUUID();
      firstMediaId = randomUUID();
      secondMediaId = randomUUID();

      for (const id of [firstMediaId, secondMediaId])
        await db('media').insert({
          id,
          userId: 'owner',
          type: 'image',
          mimeType: 'image/png',
          fileName: 'synthetic.png',
          bucket: 'private',
          key: id,
          contentHash: 'a'.repeat(64),
          fileSize: 4,
          origin: 'uploaded',
          status: 'ready',
          referenceState: 'pending_reference',
        });

      dao = new KnexMessageDao(logger, db, recall, references);

      await dao.save({
        id: messageId,
        conversationId: 'conversation',
        sequence: 73,
        role: 'assistant',
        timestamp: new Date('2026-09-17T00:00:00Z'),
        content: originalContent(),
        realtime: { source: { sessionId: 'session', entryId: 'entry' } }
      });
    });

    afterEach(async () => {
      try {
        if (client === 'pg' && /^message_update_[a-f0-9]{32}$/.test(schema))
          await db.raw('DROP SCHEMA ?? CASCADE', [schema]);
      }
      finally {
        await db?.destroy();
      }
    });

    it('preserves identity, timestamp, sequence, media and recall across growing caption updates', async () => {
      const original = await dao.getMessage(messageId);

      for (const text of ['Growing caption', 'Complete caption.']) {
        const updated = await dao.updateContent(messageId, [{ type: 'text', text }, image(firstMediaId)]);

        assert.deepEqual({ ...updated, content: original?.content }, original);
        assert.deepEqual(updated?.content, [{ type: 'text', text }, image(firstMediaId)]);
        assert.equal((await db('media_references').where({ ownerId: messageId, mediaId: firstMediaId })).length, 1);
      }

      const state = (await rawState()).recall;

      assert.equal(Number(state.desiredRevision), 3);
      assert.equal(state.dirtyFromSequence, 73);
    });

    it('does not touch references or recall for a missing/deleted message', async () => {
      await db('media_references').where({ ownerId: messageId }).delete();
      await db('messages').where({ id: messageId }).delete();

      const before = await rawState();

      assert.equal(await dao.updateContent(messageId, [image(secondMediaId)]), null);
      assert.deepEqual(await rawState(), before);
      assert.equal((await db('media').where({ id: secondMediaId }).first()).referenceState, 'pending_reference');
    });

    it('rolls back content and references when new media is unavailable', async () => {
      const before = await rawState();

      await assert.rejects(dao.updateContent(messageId, [image(randomUUID())]), /unavailable media/);
      assert.deepEqual(await rawState(), before);
    });

    it('rolls back content, media promotion and recall together after a recall failure', async () => {
      const before = await rawState();
      const failing = new KnexMessageDao(logger, db, {
        markDirty: async (trx, input) => {
          await recall.markDirty(trx, input);

          throw new Error('Injected recall failure');
        }
      }, references);

      await assert.rejects(failing.updateContent(messageId, [image(secondMediaId)]), /Injected recall failure/);
      assert.deepEqual(await rawState(), before);
      assert.equal((await db('media').where({ id: secondMediaId }).first()).referenceState, 'pending_reference');
    });

    it('serializes competing updates so final content and media references agree', async () => {
      await Promise.all([
        dao.updateContent(messageId, [{ type: 'text', text: 'First' }, image(firstMediaId)]),
        dao.updateContent(messageId, [{ type: 'text', text: 'Second' }, image(secondMediaId)]),
      ]);

      const current = await dao.getMessage(messageId);
      const ids = current!.content.flatMap(item => 'mediaId' in item ? [item.mediaId] : []);

      assert.deepEqual((await rawState()).references.map(row => row.mediaId), ids);
      assert.equal(Number((await rawState()).recall.desiredRevision), 3);
    });

    if (client === 'pg')
      it('returns null without reference writes when a concurrent delete wins the row lock', async () => {
        const removal = await db.transaction();

        await removal('media_references').where({ ownerId: messageId }).delete();
        await removal('messages').where({ id: messageId }).delete();

        let updateIssued!: () => void;
        const issued = new Promise<void>(resolve => {
          updateIssued = resolve;
        });

        const observe = (query: { sql: string }) => {
          if (query.sql.startsWith('update "messages"'))
            updateIssued();
        };

        db.on('query', observe);

        try {
          const updating = dao.updateContent(messageId, [image(secondMediaId)]);

          await issued;
          await removal.commit();

          assert.equal(await updating, null);
          assert.equal((await rawState()).references.length, 0);
          assert.equal(Number((await rawState()).recall.desiredRevision), 1);
        } finally {
          db.off('query', observe);

          if (!removal.isCompleted())
            await removal.rollback();
        }
      });
  });
