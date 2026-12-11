import assert from 'node:assert/strict';
import { verifyIdentityRemovalPreview } from './IdentityRemovalPreviewScenario.js';
import { randomUUID } from 'node:crypto';
import knex, { type Knex } from 'knex';
import { up as legacyMemories } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20250623010539_create_memories_table.js';
import { up as migrate } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20261210000100_add_adaptive_identity.js';
import { up as history } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20261210000200_identity_profile_history.js';
import { up as claims } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20261210000300_identity_run_claims.js';
import { up as links } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20261210000400_identity_evidence_links.js';
import { up as retrievalUsage } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20261210000500_identity_retrieval_usage.js';
import { up as supportAndHealth } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20261210000700_identity_support_and_worker_health.js';
import { up as changeCauses } from '../../../src/core/infrastructure/persistence/db/knex/migrations/memories/20261210000600_identity_change_causes.js';
import { AdaptiveIdentityService } from '../../../src/core/application/services/identity/AdaptiveIdentityService.js';
import { restrictToJournal } from '../../../src/core/infrastructure/persistence/repositories/identity/IdentityRecallCandidates.js';
import { mayCaptureIdentity } from '../../../src/core/infrastructure/persistence/repositories/identity/IdentityCapturePolicy.js';
import type { ConfigService } from '@gaia-framework/config';
import type { ContextScopeResolver } from '../../../src/core/domain/ports/services/ContextScopeResolver.js';
import { KnexIdentityRepository } from '../../../src/core/infrastructure/persistence/repositories/identity/KnexIdentityRepository.js';
import { KnexReflectionQueue } from '../../../src/core/infrastructure/persistence/repositories/identity/KnexReflectionQueue.js';
import { admitIdentitySource } from '../../../src/core/infrastructure/persistence/repositories/identity/AdaptiveSources.js';
import { IdentityReflection } from '../../../src/core/application/services/identity/IdentityReflection.js';
import { hashConversationRecallText } from '../../../src/core/domain/services/conversation-recall/ConversationRecallPolicy.js';
import { PERSONAL_CONTEXT_SCOPE as general } from '../../../src/core/domain/models/projects/ContextScope.js';

for (const client of ['better-sqlite3', ...(process.env.GAIA_MEMORY_TEST_PG ? ['pg'] : [])]) {
  describe('Adaptive Identity across simulated months on ' + client, () => {
    const owner = { userId: 'owner', assistantId: null };
    const atlas = { userId: 'owner', assistantId: 'atlas' };
    const month = 30 * 86_400_000;
    let db: Knex, admin: Knex | undefined, schema: string, repo: KnexIdentityRepository, now: number;
    const trait = 'I prefer allowing longer pauses during evening calls.';
    beforeEach(async () => {
      schema = 'identity_' + randomUUID().replaceAll('-', '');
      if (client === 'pg') {
        admin = knex({ client, connection: process.env.GAIA_MEMORY_TEST_PG });
        await admin.raw('CREATE SCHEMA ??', [schema]);
        db = knex({ client, connection: process.env.GAIA_MEMORY_TEST_PG, searchPath: [schema] });
      } else {
        db = knex({ client, connection: { filename: ':memory:' }, useNullAsDefault: true });
        await db.raw('PRAGMA foreign_keys=ON');
      }
      await db.schema.createTable('users', (t) => t.string('id').primary());
      await db.schema.createTable('assistants', (t) => {
        t.string('id').primary();
        t.string('createdBy');
        t.string('name');
      });
      await db.schema.createTable('projects', (t) => {
        t.string('id').primary();
        t.string('userId');
        t.string('memoryMode');
      });
      await db.schema.createTable('conversations', (t) => {
        t.string('id').primary();
        t.string('userId');
        t.string('assistantId');
        t.string('projectId');
        t.string('purpose');
        t.boolean('fresh');
      });
      await db.schema.createTable('conversation_participants', (t) => {
        t.string('conversationId');
        t.string('participantType');
        t.string('userId');
      });
      await db.schema.createTable('memory_learning', (t) => {
        t.string('userId');
        t.boolean('enabled');
        t.bigInteger('enabledSince');
      });
      await db.schema.createTable('conversation_recall_preferences', (t) => {
        t.string('userId');
        t.boolean('enabled');
      });
      await db.schema.createTable('messages', (t) => {
        t.uuid('id').primary();
        t.string('conversationId');
        t.string('role');
        t.text('content');
      });
      await db.schema.createTable('runs', (t) => {
        t.uuid('id').primary();
        t.string('userId');
        t.string('conversationId');
        t.string('origin');
        t.string('triggerMessageId');
        t.string('resultMessageId');
        t.string('status');
      });
      await db.schema.createTable('tool_invocations', (t) => {
        t.uuid('runId');
        t.string('conversationId');
        t.string('functionName');
        t.string('status');
        t.timestamp('createdAt');
      });
      await db.schema.createTable('memory_sources', (t) => {
        t.uuid('messageId').primary();
        t.string('userId');
        t.string('conversationId');
        t.string('projectId');
        t.string('contentHash');
        t.bigInteger('observedAt');
      });
      // Upgrade a database with an existing user, assistant, project, and saved user memory.
      await db('users').insert([{ id: 'owner' }, { id: 'other' }]);
      await db('assistants').insert({ id: 'atlas', createdBy: 'owner', name: 'Atlas' });
      await db('projects').insert({ id: 'voice', userId: 'owner', memoryMode: 'default' });
      await legacyMemories(db);
      const saved = {
        id: randomUUID(),
        userId: 'owner',
        content: 'I keep the rehearsal notes.',
        contentHash: 'existing',
      };
      await db('memories').insert(saved);
      await migrate(db);
      await history(db);
      await claims(db);
      await links(db);
      await retrievalUsage(db);
      await changeCauses(db);
      await supportAndHealth(db);
      assert.deepEqual(
        await db('memories').where({ id: saved.id }).first('id', 'userId', 'content', 'contentHash'),
        saved,
      );
      assert.equal((await db('adaptive_sources').select('messageId')).length, 0);
      await db('memory_learning').insert({ userId: 'owner', enabled: true, enabledSince: 0 });
      repo = new KnexIdentityRepository(db);
      await repo.changeMode(owner, 'learn', 0);
      await repo.changeMode(atlas, 'learn', 0);
      // Start after live consent timestamps and away from the UTC quota rollover.
      const tomorrow = new Date();
      tomorrow.setUTCHours(36, 0, 0, 0);
      now = tomorrow.getTime();
    });
    afterEach(async () => {
      await db?.destroy();
      if (admin) {
        await admin.raw('DROP SCHEMA ?? CASCADE', [schema]);
        await admin.destroy();
        admin = undefined;
      }
    });

    async function source(text: string, assistantId: string | null, projectId: string | null, fresh = false) {
      const conversationId = randomUUID(),
        messageId = randomUUID();
      await db.transaction(async (tx) => {
        await tx('conversations').insert({
          id: conversationId,
          assistantId,
          projectId,
          userId: 'owner',
          purpose: 'chat',
          fresh,
        });
        await tx('conversation_participants').insert({
          conversationId,
          userId: 'owner',
          participantType: 'user',
        });
        await tx('messages').insert({
          id: messageId,
          conversationId,
          role: 'user',
          content: JSON.stringify([{ type: 'text', text }]),
        });
        await tx('memory_sources').insert({
          messageId,
          projectId,
          conversationId,
          userId: 'owner',
          observedAt: now,
          contentHash: hashConversationRecallText(text),
        });
        await admitIdentitySource(tx, 'owner', conversationId, messageId, now);
      });
      return { conversationId, messageId };
    }

    function reflect() {
      const worker = new IdentityReflection(
        new KnexReflectionQueue(db),
        async (task) => [
          { kind: 'preference', content: trait, evidence: task.source },
          {
            kind: 'reflection',
            content: 'Unsourced text.',
            evidence: 'A fabricated quote absent from the event.',
          },
        ],
        () => now,
      );
      return worker.cycle(new AbortController().signal, 100, false);
    }

    it('uses independent paraphrases without copying their wording or carrying support across a tightened project', async () => {
      await source('Tonight the slow tempo helped me finish speaking.', null, null);
      await reflect();
      const target = (await repo.journal(owner, {})).entries[0];
      now += month;
      await source(
        'In the second rehearsal, leaving time between phrases also let me complete my answer.',
        null,
        'voice',
      );
      const queue = new KnexReflectionQueue(db);
      const task = (await queue.claim(now, 100))!;
      assert.ok(task.comparisonCandidates.some((row) => row.id === target.id));
      const content = 'I favor a measured cadence during evening conversations.';
      await queue.finish(
        task,
        [{ kind: 'preference', content, evidence: task.source, corroborates: target }],
        now,
      );
      const newer = (await repo.journal(owner, { projectId: 'voice' })).entries[0];
      assert.equal(newer.content, content);
      assert.deepEqual(
        (await repo.profile(owner, general)).map((row) => row.id),
        [target.id],
      );
      assert.equal((await repo.details(owner, target.id, general)).related[0].entry.id, newer.id);
      assert.equal((await repo.changes(owner, general)).entries[0].causeEntryId, newer.id);
      assert.deepEqual((await repo.impact(owner, newer.id)).affectedTendencies, [
        { id: target.id, content: target.content },
      ]);
      await db('projects').where('id', 'voice').update({ memoryMode: 'project-only' });
      assert.equal((await repo.profile(owner, general)).length, 0);
      assert.equal(
        (await repo.profile(owner, { ...general, mode: 'project-only', projectId: 'voice' })).length,
        0,
      );
      assert.equal((await repo.details(owner, target.id, general)).related.length, 0);
      assert.equal((await repo.impact(owner, newer.id)).affectedTendencies.length, 0);
      await db('projects').where('id', 'voice').update({ memoryMode: 'default' });
      await repo.edit(owner, newer.id, {
        revision: newer.revision,
        content: 'I prefer getting to the point.',
      });
      assert.ok(!(await repo.profile(owner, general)).some((row) => row.id === target.id));
    });

    it('can use a separately reported experience as support in either chronological order', async () => {
      const queue = new KnexReflectionQueue(db);
      for (const experienceFirst of [true, false]) {
        const destination = experienceFirst ? 'voice' : null;
        const a = experienceFirst ? 'experience' : 'lesson';
        const b = experienceFirst ? 'lesson' : 'experience';
        await source(
          experienceFirst
            ? 'I finished the first reading when you used line breaks.'
            : 'I understood your spelling after the first readback.',
          null,
          destination,
        );
        const initial = (await queue.claim(now, 100))!;
        await queue.finish(
          initial,
          [
            {
              kind: a,
              content: experienceFirst
                ? 'We split the reading into lines.'
                : 'I use a readback for spelling.',
              evidence: initial.source,
            },
          ],
          now,
        );
        const previous = (await repo.journal(owner, { projectId: destination, kind: a })).entries[0];
        now += month;
        await source(
          experienceFirst
            ? 'I completed a second poem after your line breaks.'
            : 'I spelled a different name correctly after the second readback.',
          null,
          destination,
        );
        const followup = (await queue.claim(now, 100))!;
        await queue.finish(
          followup,
          [
            {
              kind: b,
              content: experienceFirst
                ? 'I break up lines for readings.'
                : 'We checked the second name together.',
              evidence: followup.source,
              corroborates: previous,
            },
          ],
          now,
        );
        const next = (await repo.journal(owner, { projectId: destination, kind: b })).entries[0];
        const tendency = experienceFirst ? next : previous;
        const supporter = experienceFirst ? previous : next;
        const profile = await repo.profile(owner, general);
        assert.ok(profile.some((row) => row.id === tendency.id));
        assert.ok(!profile.some((row) => row.id === supporter.id));
        assert.ok(
          (await repo.details(owner, tendency.id, general)).related.some(
            (link) => link.relation === 'supports' && link.entry.id === supporter.id,
          ),
        );
        now += month;
      }
    });

    it('previews the net named reset across GAIA, the general profile and distinct private projects', async () => {
      await verifyIdentityRemovalPreview(db, repo, source);
    });

    it('bounds the list of affected tendencies and leaves other identities untouched', async () => {
      const queue = new KnexReflectionQueue(db);
      for (let n = 0; n < 14; n++) {
        const evidence = 'During rehearsal number ' + n + ' the short pause worked.';
        await source(evidence, null, null);
        const task = (await queue.claim(now, 100))!;
        await queue.finish(
          task,
          [{ kind: 'lesson', content: 'I paused in rehearsal ' + n + '.', evidence }],
          now,
        );
        const entry = (await repo.journal(owner, { query: 'I paused in rehearsal ' + n + '.' })).entries[0];
        await repo.edit(owner, entry.id, { revision: entry.revision, pinned: true });
        now += 100;
      }
      const impact = await repo.impact(owner);
      assert.equal(impact.entries, 14);
      assert.equal(impact.affectedTendencies.length, 12);
      assert.equal(impact.affectedTendenciesTruncated, true);
      assert.equal((await repo.impact(atlas)).affectedTendencies.length, 0);
    });

    it('rechecks project privacy, candidate revisions and source consent before a paid comparison', async () => {
      await source('Our original performance used a quiet introduction.', null, 'voice');
      await reflect();
      const prior = (await repo.journal(owner, {})).entries[0];
      now += month;
      const evt = await source('The quiet opening worked in our second performance.', null, null);
      const task = (await new KnexReflectionQueue(db).claim(now, 10))!;
      assert.ok(await task.reserveComparison([prior]));
      await db('projects').where('id', 'voice').update({ memoryMode: 'project-only' });
      assert.equal(await task.reserveComparison([prior]), false);
      await db('projects').where('id', 'voice').update({ memoryMode: 'default' });
      const revised = await repo.edit(owner, prior.id, {
        revision: prior.revision,
        content: 'I wait for a cue before starting.',
      });
      assert.equal(await task.reserveComparison([prior]), false);
      await db('conversations').where('id', evt.conversationId).update({ fresh: true });
      assert.equal(await task.reserveComparison([revised]), false);
    });

    it('reports actual worker heartbeats and an identity-private backlog even when the worker has stopped', async () => {
      await source('We recorded the first rehearsal together.', null, null);
      const health = (clock: number, who = owner) => repo.workerStatus(who, 'dedicated-worker', clock, true);
      assert.deepEqual(await health(now + 5000), {
        status: 'unavailable',
        lastSeenAt: null,
        oldestPendingAgeMs: 5000,
      });
      assert.equal((await repo.workerStatus(atlas, 'dedicated-worker', now, true)).oldestPendingAgeMs, null);
      await db('adaptive_worker_health').insert({ hostMode: 'dedicated-worker', lastSeenAt: now });
      assert.equal((await health(now)).status, 'running');
      assert.equal((await health(now + 46_000)).status, 'stale');
      assert.equal((await repo.workerStatus(owner, 'inline', now, true)).status, 'unavailable');
      await reflect();
      assert.equal((await health(now + month)).oldestPendingAgeMs, null);
    });

    it('retains meaningful episodes, promotes independent evidence, and withdraws private support', async () => {
      await source('I liked your evening pace today.', null, null);
      await reflect();
      assert.equal((await repo.profile(owner, general)).length, 0);
      now += month * 6;
      await source('The longer pauses made your voice sound natural tonight.', null, 'voice');
      await reflect();
      assert.equal((await repo.profile(owner, general))[0]?.content, trait);
      assert.equal((await repo.journal(owner, {}, general)).entries.length, 2);
      assert.equal((await repo.journal(atlas, {}, general)).entries.length, 0);
      await db('projects').where({ id: 'voice' }).update({ memoryMode: 'project-only' });
      assert.equal((await repo.profile(owner, general)).length, 0);
      assert.equal((await repo.journal(owner, {}, general)).entries.length, 1);
      const inside = { ...general, mode: 'project-only' as const, projectId: 'voice' };
      assert.equal((await repo.journal(owner, {}, inside)).entries.length, 1);
      assert.equal((await repo.profile(owner, inside)).length, 0);
      assert.equal((await repo.journal(owner, {}, { ...general, fresh: true })).entries.length, 0);
    });

    it('identifies the supporting occasion and the later contradiction without leaking a forgotten cause', async () => {
      await source('I felt unhurried during our first rehearsal.', null, 'voice');
      await reflect();
      now += month;
      await source('The pauses helped me finish the second rehearsal.', null, 'voice');
      await reflect();
      const entries = (await repo.journal(owner, { kind: 'preference' })).entries;
      const target = entries[0];
      const promoted = await repo.changes(owner, general);
      assert.equal(promoted.entries[0].causeEntryId, entries[1].id);
      now += month;
      await source('I felt the pauses made this last run too slow.', null, 'voice');
      const queue = new KnexReflectionQueue(db);
      const task = (await queue.claim(now, 100))!;
      await queue.finish(
        task,
        [
          {
            kind: 'reflection',
            content: 'Long pauses can interrupt this rehearsal.',
            evidence: task.source,
            related: { id: target.id, revision: target.revision, relation: 'contradicts' },
          },
        ],
        now,
      );
      const thought = (await repo.journal(owner, { kind: 'reflection' })).entries[0];
      const changes = (await repo.changes(owner, general)).entries;
      assert.ok(changes.some((e) => e.id === target.id && e.retired && e.causeEntryId === thought.id));
      await repo.forget(owner, thought.id, thought.revision);
      assert(!(await repo.changes(owner, general)).entries.some((e) => e.causeEntryId === thought.id));
    });

    it('never counts a restatement or two descendants of one reflection as independent corroboration', async () => {
      const queue = new KnexReflectionQueue(db);
      await source('Our microphone rehearsal used longer pauses.', null, null);
      await reflect();
      const original = (await repo.journal(owner, {})).entries[0];
      for (const evidence of ['I reviewed the original rehearsal notes.', 'I read the same summary again.']) {
        now += month;
        await source(evidence, null, null);
        const task = (await queue.claim(now, 100))!;
        assert.equal(
          await queue.finish(
            task,
            [
              {
                kind: 'preference',
                content: trait,
                evidence,
                related: { id: original.id, revision: 1, relation: 'derived_from' },
              },
            ],
            now,
          ),
          1,
        );
      }
      assert.equal((await repo.journal(owner, {})).entries.length, 3);
      assert.deepEqual(await repo.profile(owner, general), []);
      assert.deepEqual((await repo.changes(owner, general)).entries, []);
      assert(!(await repo.details(owner, original.id)).related.some((item) => item.relation === 'supports'));
    });

    it('preserves source revisions, shared provenance, dates and dependent forgetting', async () => {
      const queue = new KnexReflectionQueue(db);
      await source('I verified that the longer pauses helped our rehearsal.', 'atlas', 'voice');
      const first = (await queue.claim(now, 5))!;
      const original = {
        kind: 'lesson' as const,
        content: 'I leave more time after each question.',
        evidence: '"' + first.source + '"',
      };
      assert.equal(await queue.finish(first, [original], now), 1);
      const entry = (
        await repo.journal(atlas, { from: new Date(now).toISOString(), author: 'identity', status: 'active' })
      ).entries[0];
      assert.equal(entry.evidence, first.source);
      assert.equal((await repo.journal(atlas, { to: new Date(now).toISOString() })).entries.length, 0);
      const copy = await repo.share(atlas, entry.id, 1);
      assert.equal(copy.author, 'shared');
      assert.equal((await repo.share(atlas, entry.id, 1)).id, copy.id);
      await repo.edit(owner, copy.id, { revision: 1, content: 'Atlas reports that longer pauses help.' });
      now += month;
      await source('We reviewed the extra breathing room in the same rehearsal.', 'atlas', 'voice');
      const next = (await queue.claim(now, 5))!;
      await queue.finish(
        next,
        [
          {
            kind: 'reflection',
            evidence: next.source,
            content: 'I value that pacing lesson.',
            related: { id: entry.id, revision: 1, relation: 'derived_from' },
          },
        ],
        now,
      );
      const thought = (await repo.journal(atlas, { kind: 'reflection' })).entries[0];
      assert.equal((await repo.details(atlas, thought.id, general)).related[0].entry.id, entry.id);
      assert.deepEqual(await repo.impact(atlas, entry.id), {
        entries: 1,
        derivedEntries: 1,
        sharedLessons: 1,
        affectedTendencies: [{ id: copy.id, content: 'Atlas reports that longer pauses help.' }],
        affectedTendenciesTruncated: false,
      });
      assert.deepEqual(await repo.impact(atlas), {
        entries: 2,
        derivedEntries: 0,
        sharedLessons: 1,
        affectedTendencies: [{ id: copy.id, content: 'Atlas reports that longer pauses help.' }],
        affectedTendenciesTruncated: false,
      });
      await assert.rejects(repo.impact(owner, entry.id));
      await repo.forget(atlas, entry.id, 1);
      assert.equal((await repo.journal(owner, {})).entries.length, 0);
      assert.equal((await repo.journal(atlas, {})).entries.length, 0);
    });

    it('preserves an older distinct tendency under repeated updates over six months', async () => {
      for (let index = 0; index < 48; index++) {
        const evidence = 'We reviewed our performance at rehearsal ' + index + '.';
        const turn = await source(evidence, null, null);
        await db('adaptive_entries').insert({
          id: randomUUID(),
          messageId: turn.messageId,
          kind: 'lesson',
          content: index === 0 ? 'I ask before repeating the summary.' : trait,
          evidence,
          author: 'owner',
          contentHash: 'same',
          revision: 1,
          recordedAt: now,
        });
        now += month / 8;
      }
      assert.deepEqual(
        (await repo.profile(owner, general)).map((row) => row.content),
        [trait, 'I ask before repeating the summary.'],
      );
    });

    it('bounds model requests, reclaims leases and leaves shadow mode empty', async () => {
      await source('We adjusted the pace during a rehearsal.', null, null);
      const queue = new KnexReflectionQueue(db);
      const lost = (await queue.claim(now, 1))!;
      assert.ok(lost);
      now += 90_001;
      assert.equal(await queue.claim(now, 1), undefined);
      now += 86_400_000;
      const recovered = (await queue.claim(now, 2))!;
      assert.notEqual(lost.lease, recovered.lease);
      assert.equal(
        await queue.finish(lost, [{ kind: 'experience', content: trait, evidence: lost.source }], now),
        0,
      );
      await queue.retry(recovered, now);
      now += 60_000;
      const shadow = new IdentityReflection(
        queue,
        async (task) => [{ kind: 'experience', content: trait, evidence: task.source }],
        () => now,
      );
      assert.equal(await shadow.cycle(new AbortController().signal, 5, true), 'processed');
      assert.equal((await repo.journal(owner, {})).entries.length, 0);
    });

    it('honors a deployment with history off by default and an explicit opt-out', async () => {
      const config = {
        getOptionalBoolean: (key: string) =>
          key === 'adaptiveIdentity.enabled' || key === 'conversationRecall.enabled',
      } as unknown as ConfigService;
      assert.equal(await mayCaptureIdentity(db, config, 'owner'), false);
      await source('We rehearsed the second act together.', null, null);
      const queue = new KnexReflectionQueue(db, false);
      assert.equal(await queue.claim(now, 100), undefined);
      await db('conversation_recall_preferences').insert({ userId: 'owner', enabled: true });
      assert.equal(await mayCaptureIdentity(db, config, 'owner'), true);
      const claimed = (await queue.claim(now, 100))!;
      assert.ok(claimed);
      await db('conversation_recall_preferences').where({ userId: 'owner' }).update({ enabled: false });
      assert.equal(
        await queue.finish(claimed, [{ kind: 'experience', content: trait, evidence: claimed.source }], now),
        0,
      );
      assert.equal((await repo.journal(owner, {})).entries.length, 0);
    });

    it('revalidates model tool claims and never returns a record nominated for another identity', async () => {
      const mine = await source('Our timing rehearsal was helpful.', null, null);
      await reflect();
      const theirs = await source('I appreciated the rehearsal with Atlas.', 'atlas', null);
      await reflect();
      await db.schema.createTable('conversation_recall_chunks', (table) => table.uuid('id').primary());
      await db.schema.createTable('conversation_recall_chunk_sources', (table) => {
        table.uuid('chunkId');
        table.uuid('messageId');
      });
      const [mineChunk, atlasChunk] = [randomUUID(), randomUUID()];
      await db('conversation_recall_chunks').insert([{ id: mineChunk }, { id: atlasChunk }]);
      await db('conversation_recall_chunk_sources').insert([
        { chunkId: mineChunk, messageId: mine.messageId },
        { chunkId: atlasChunk, messageId: theirs.messageId },
      ]);
      const chunks = await db('conversation_recall_chunks as c')
        .modify((query) => restrictToJournal(query, db, { userId: owner.userId, identityAssistantId: null }))
        .select('c.id');
      assert.deepEqual(
        chunks.map((row: { id: string }) => row.id),
        [mineChunk],
      );
      const config = {
        getOptionalBoolean: () => true,
        getOptionalString: () => 'model',
      } as unknown as ConfigService;
      const scopes = { resolve: async () => general } as unknown as ContextScopeResolver;
      const service = new AdaptiveIdentityService(repo, config, scopes, {
        validateSemanticConfiguration: async () => true,
        search: async () =>
          ({ results: [{ messages: [theirs, mine] }], resultCount: 1, mode: 'hybrid' }) as never,
      });
      const runId = randomUUID();
      await db('runs').insert({
        id: runId,
        userId: 'owner',
        conversationId: mine.conversationId,
        origin: 'interactive',
        status: 'completed',
        triggerMessageId: mine.messageId,
      });
      const result = await service.tool(
        'owner',
        mine.conversationId,
        general,
        'search_self_memories',
        { query: 'paraphrase' },
        runId,
      );
      assert.ok('entries' in result && result.entries && result.entries.length === 1);
      assert.equal(result.entries[0].messageId, mine.messageId);
      assert.equal((await repo.claims(runId)).length, 1);
      const repeat = await service.tool(
        'owner',
        mine.conversationId,
        general,
        'search_self_memories',
        { query: 'paraphrase' },
        runId,
      );
      assert.deepEqual(repeat, { entries: [] });
      for (let remaining = 10; remaining > 0; remaining--) assert.ok(await repo.reserveRead(runId));
      await assert.rejects(
        service.tool('owner', mine.conversationId, general, 'get_adaptive_identity', {}, runId),
        /limit/,
      );
      await db('runs').where({ id: runId }).update({ origin: 'scheduled' });
      await assert.rejects(
        service.tool('owner', mine.conversationId, general, 'get_adaptive_identity', {}, runId),
      );
      const lookup = await source('What do you remember about a rehearsal?', null, null);
      const delayed = new AdaptiveIdentityService(repo, config, scopes, {
        validateSemanticConfiguration: async () => true,
        search: async () => {
          await db('conversations').where({ id: lookup.conversationId }).update({ fresh: true });
          return { results: [{ messages: [mine] }], resultCount: 1, mode: 'hybrid' } as never;
        },
      });
      await assert.rejects(
        delayed.tool('owner', lookup.conversationId, general, 'search_self_memories', {
          query: 'paraphrase',
        }),
      );
      await repo.forget(owner, result.entries[0].id, 1);
      await assert.rejects(service.validateRun(runId, 'owner', mine.conversationId, general));
    });

    it('fences a paused worker, Fresh and shared input, and rejects another owner', async () => {
      await source('Fresh private rehearsal.', null, null, true);
      assert.equal(await reflect(), 'idle');
      const shared = await source('A shared rehearsal.', null, null);
      await db('conversation_participants').insert({
        conversationId: shared.conversationId,
        userId: 'other',
        participantType: 'user',
      });
      assert.equal(await reflect(), 'idle');
      await source('A private rehearsal with Atlas.', 'atlas', null);
      const queue = new KnexReflectionQueue(db);
      const leased = await queue.claim(now, 1);
      assert.ok(leased);
      await repo.changeMode(atlas, 'use', 1);
      await queue.finish(
        leased,
        [{ kind: 'reflection', content: trait, evidence: leased.source }],
        now + month,
      );
      assert.deepEqual((await repo.journal(atlas, {})).entries, []);
      await assert.rejects(repo.policy({ userId: 'other', assistantId: 'atlas' }));
      await assert.rejects(repo.changeMode(atlas, 'learn', 1));
    });

    it('supports owner correction and revision history and prevents a forgotten record from replaying', async () => {
      const origin = await source('Atlas paused to let me finish speaking.', 'atlas', null);
      await reflect();
      const original = (await repo.journal(atlas, {})).entries[0];
      const updated = await repo.edit(atlas, original.id, {
        revision: 1,
        content: 'I leave room for a reply.',
        pinned: true,
      });
      assert.equal(updated.author, 'owner');
      assert.equal((await repo.revisions(atlas, original.id)).length, 2);
      const changes = await repo.changes(atlas, general);
      assert.equal(changes.entries[0].content, updated.content);
      assert.equal(changes.entries[0].previousContent, original.content);
      assert.equal(changes.entries[0].causeEntryId, original.id);
      assert.equal((await repo.profile(atlas, general))[0].id, original.id);
      await repo.forget(atlas, original.id, 2);
      now += month;
      await db.transaction((tx) =>
        admitIdentitySource(tx, 'owner', origin.conversationId, origin.messageId, now),
      );
      assert.equal(await reflect(), 'idle');
      assert.deepEqual((await repo.journal(atlas, {})).entries, []);
    });
  });
}
