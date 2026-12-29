import { addProjectContextSchema } from '../../ProjectContextSchema.test.fixture.js';
import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import createKnex, { type Knex } from "knex";
import { up } from "../../db/knex/migrations/conversations/20260715000100_create_conversation_recall_tables.js";
import * as searchKeys from "../../db/knex/migrations/conversations/20261222004000_index_conversation_fts_deletes.js";
import { up as createMessagesTable } from "../../db/knex/migrations/messages/20250623010752_create_messages_table.js";
import { KnexConversationRecallCanonicalRepository } from "./KnexConversationRecallCanonicalRepository.js";
import { KnexConversationRecallIndexRepository } from "./KnexConversationRecallIndexRepository.js";
import { KnexConversationRecallMutationRecorder } from "./KnexConversationRecallMutationRecorder.js";
import { buildConversationRecallChunks, hashConversationRecallText } from "../../../../domain/services/conversation-recall/ConversationRecallPolicy.js";
import { ConversationRecallIndexingWorkerImpl } from "../../../../application/services/conversation-recall/ConversationRecallIndexingWorkerImpl.js";
import { EmbeddingServiceImpl } from "../../../../domain/services/memory/EmbeddingServiceImpl.js";
import { WinstonLoggerService } from "../../../services/logging/WinstonLoggerService.js";
import { TelemetryMetricsService } from "../../../services/telemetry/TelemetryMetricsService.js";
import { ConfigService } from "@gaia-framework/config";
import sinon from "sinon";
import { ConversationRecallValidationError } from "../../../../domain/models/conversation-recall/ConversationRecall.js";
import {
  buildPostgresConversationRecallWebsearchQuery,
  KnexConversationRecallSearchRepository,
} from "./KnexConversationRecallSearchRepository.js";
import { up as createEmbeddings } from "../../db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js";

const SPACE_KEY = `es_${"2".repeat(64)}`;
const GENERATION_ID = "00000000-0000-0000-0000-000000000201";
const { expect } = chai;
chai.use(chaiAsPromised);

describe("conversation recall SQLite persistence", () => {
  let knex: Knex;
  const tokens = {
    count: (text: string) => text.split(/\s+/u).filter(Boolean).length,
    truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" "),
  };

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.raw("PRAGMA foreign_keys = ON");
    await knex.schema.createTable("users", table => table.string("id").primary());
    await createEmbeddings(knex);
    await knex.schema.createTable("conversations", table => {
      table.boolean('fresh').notNullable().defaultTo(false);
      table.string('purpose').notNullable().defaultTo('chat');
      table.string("id").primary();
      table.string("userId");
      table.string("title").notNullable();
      table.timestamp("createdAt").notNullable();
      table.timestamp("lastActivityAt").nullable();
    });
    await createMessagesTable(knex);
    await knex.schema.createTable("conversation_participants", table => {
      table.string("conversationId").notNullable();
      table.string("userId").notNullable();
      table.string("participantType").notNullable();
    });
    await up(knex);
    await addProjectContextSchema(knex);
    await knex("embedding_spaces").insert({
      key: SPACE_KEY, profileId: "recall-test", provider: "test", providerModel: "model", dimension: 2,
      modality: "text", metric: "cosine", normalization: "provider", documentProfile: "document",
      queryProfile: "query", profileVersion: 1, definitionHash: "2".repeat(64),
    });
    await knex("embedding_projection_generations").insert({
      id: GENERATION_ID, feature: "conversation-recall", scopeKey: "primary", profileId: "recall-test",
      embeddingSpaceKey: SPACE_KEY, sourceSchemaVersion: 2, chunkerVersion: 2, projectionVersion: 1,
      status: "active", requiredCount: 0, readyCount: 0, failedCount: 0,
    });
    await knex("users").insert([{ id: "user-1" }, { id: "user-2" }]);
    await knex("conversations").insert({ id: "10000000-0000-0000-0000-000000000001", title: "Docker deployment", createdAt: new Date(), lastActivityAt: new Date() });
    await knex("conversation_participants").insert({ conversationId: "10000000-0000-0000-0000-000000000001", userId: "user-1", participantType: "user" });
    await knex("conversation_recall_index_state").insert({
      conversationId: "10000000-0000-0000-0000-000000000001",
      desiredRevision: 1,
      activeLexicalRevision: 1,
      activeSemanticRevision: 1,
      activeSemanticGenerationId: GENERATION_ID,
      activeSemanticEmbeddingSpaceKey: SPACE_KEY,
      fullRebuildRequired: false,
      chunkerVersion: 1,
      projectionSchemaVersion: 1,
      extractionPolicyVersion: 1,
    });
  });

  afterEach(async () => knex.destroy());

  async function insertChunk(id: string, body: string, vector: readonly number[]): Promise<void> {
    const [{ count }] = await knex("conversation_recall_revision_chunks").count<{ count: number }[]>("* as count");
    await knex("conversation_recall_chunks").insert({
      id,
      conversationId: "10000000-0000-0000-0000-000000000001",
      chunkerVersion: 1,
      projectionSchemaVersion: 1,
      extractionPolicyVersion: 1,
      startSequence: 1,
      endSequence: 2,
      startedAt: new Date(),
      endedAt: new Date(),
      title: "Docker deployment",
      body,
      embeddingText: `Conversation: Docker deployment\n\n${body}`,
      tokenCount: 10,
      contentHash: id.replaceAll("-", "").padEnd(64, "0").slice(0, 64),
      sourceCount: 0,
    });
    await knex("conversation_recall_revision_chunks").insert({
      conversationId: "10000000-0000-0000-0000-000000000001",
      revision: 1,
      ordinal: Number(count),
      chunkId: id,
    });
    const chunk = await knex("conversation_recall_chunks").where({ id }).first();
    await knex("conversation_recall_embeddings").insert({
      chunkId: id,
      conversationId: chunk.conversationId,
      generationId: GENERATION_ID,
      embeddingSpaceKey: SPACE_KEY,
      model: "model",
      contentHash: chunk.contentHash,
      embedding: JSON.stringify(vector),
      dimension: 2,
      status: "ready",
      attemptCount: 1,
      nextAttemptAt: new Date(),
    });
  }

  it('rechecks project eligibility in search, history, recaps and canonical hydration after a move', async () => {
    const now = new Date();
    await knex('projects').insert([
      { id: 'a', userId: 'user-1', name: 'A', memoryMode: 'project-only', createdAt: now, updatedAt: now },
      { id: 'b', userId: 'user-1', name: 'B', memoryMode: 'project-only', createdAt: now, updatedAt: now },
    ]);
    const conversationId = '10000000-0000-0000-0000-000000000001';
    const chunkId = '20000000-0000-0000-0000-000000000099';
    await insertChunk(chunkId, 'User: docker private marker', [1, 0]);
    await knex('conversations').where({ id: conversationId }).update({ projectId: 'a' });
    const search = new KnexConversationRecallSearchRepository(knex);
    const canonical = new KnexConversationRecallCanonicalRepository(knex, tokens);
    const a = { version: 1, projectId: 'a', mode: 'project-only' } as const;
    const b = { version: 1, projectId: 'b', mode: 'project-only' } as const;
    const ordinary = { version: 1, projectId: null, mode: 'default' } as const;
    const common = { userId: 'user-1', defaultEnabled: true, limit: 1 };

    expect(await search.searchLexical({ ...common, query: 'docker', contextScope: a })).to.have.length(1);
    for (const contextScope of [ordinary, b]) {
      expect(await search.searchLexical({ ...common, query: 'docker', contextScope })).to.have.length(0);
      expect(await search.searchSemantic({ ...common, contextScope, generationId: GENERATION_ID,
        embeddingSpaceKey: SPACE_KEY, embedding: [1, 0], dimension: 2, minSimilarity: 0 })).to.have.length(0);
      expect((await canonical.getRecentConversations({ ...common, contextScope })).conversations).to.have.length(0);
      expect(await canonical.getConversationHistory({ ...common, contextScope, conversationId, maxMessages: 10, maximumTokens: 1000 })).to.be.null;
      expect(await canonical.getRecapSourcePage({ ...common, contextScope, conversationId })).to.be.null;
      expect(await canonical.hydrateCandidate({ ...common, contextScope, conversationId, chunkId, startSequence: 1, endSequence: 2, maximumTokens: 1000 })).to.be.null;
    }

    await knex('conversations').where({ id: conversationId }).update({ projectId: 'b' });
    expect(await search.searchLexical({ ...common, query: 'docker', contextScope: a })).to.have.length(0);
    expect(await canonical.hydrateCandidate({ ...common, contextScope: a, conversationId, chunkId, startSequence: 1, endSequence: 2, maximumTokens: 1000 })).to.be.null;
    expect(await search.searchLexical({ ...common, query: 'docker', contextScope: b })).to.have.length(1);
  });

  it('rejects a history cursor after a chat moves to another project even when the new scope can read it', async () => {
    const now = new Date();
    await knex('projects').insert(['a', 'b'].map(id => ({ id, userId: 'user-1', name: id, memoryMode: 'project-only', createdAt: now, updatedAt: now })));
    const conversationId = '10000000-0000-0000-0000-000000000001';
    await knex('conversations').where({ id: conversationId }).update({ projectId: 'a' });
    await knex('messages').insert({ id: '70000000-0000-0000-0000-000000000099', conversationId, sequence: 1,
      role: 'assistant', content: JSON.stringify([{ type: 'text', text: Array.from({ length: 40 }, (_, i) => `marker${i}`).join(' ') }]), timestamp: now });
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);
    const common = { userId: 'user-1', defaultEnabled: true, conversationId, maxMessages: 1, maximumTokens: 8 };
    const a = { version: 1, mode: 'project-only', projectId: 'a' } as const;
    const b = { ...a, projectId: 'b' };
    const page = await repository.getConversationHistory({ ...common, contextScope: a });
    expect(page?.nextCursor).to.be.a('string');

    await knex('conversations').where({ id: conversationId }).update({ projectId: 'b' });
    expect(await repository.getConversationHistory({ ...common, contextScope: a, cursor: page!.nextCursor })).to.be.null;
    await expect(repository.getConversationHistory({ ...common, contextScope: b, cursor: page!.nextCursor }))
      .to.be.rejectedWith(ConversationRecallValidationError);
    expect((await repository.getConversationHistory({ ...common, contextScope: b }))?.messages).to.have.length(1);
  });

  it("keeps lexical and semantic candidates participant-scoped", async () => {
    const id = "20000000-0000-0000-0000-000000000001";
    await insertChunk(id, "User: deploy docker compose with redis", [1, 0]);
    const repository = new KnexConversationRecallSearchRepository(knex);
    const common = { defaultEnabled: true, limit: 10 };

    expect((await repository.searchLexical({ ...common, userId: "user-1", query: "docker" })).map(item => item.chunk.id)).to.deep.equal([id]);
    expect(await repository.searchLexical({ ...common, userId: "user-2", query: "docker" })).to.deep.equal([]);
    const semantic = await repository.searchSemantic({ ...common, userId: "user-1", generationId: GENERATION_ID, embeddingSpaceKey: SPACE_KEY, embedding: [1, 0], dimension: 2, minSimilarity: 0.99 });
    expect(semantic).to.have.length(1);
    expect(semantic[0].score).to.equal(1);
  });

  for (const [reason, change] of [['child', {purpose: 'subagent'}], ['Fresh', {fresh: true}]] as const)
  it('excludes ' + reason + ' transcripts from dirty recording, indexing, lexical/semantic recall and canonical recap', async () => {
    const conversationId = '10000000-0000-0000-0000-000000000001';
    const chunkId = '20000000-0000-0000-0000-000000000099';
    await insertChunk(chunkId, 'User: private child docker findings', [1, 0]);
    await knex('conversations').where({ id: conversationId }).update(change);
    const recorder = new KnexConversationRecallMutationRecorder();
    const before = await knex('conversation_recall_index_state').where({ conversationId }).first();
    await knex.transaction(trx => recorder.markDirty(trx, { conversationId, dirtyFromSequence: 1 }));
    const after = await knex('conversation_recall_index_state').where({ conversationId }).first();
    expect(after.desiredRevision).to.equal(before.desiredRevision);
    const index = new KnexConversationRecallIndexRepository(knex, recorder);
    expect((await index.markBackfillBatch({ defaultEnabled: true, limit: 10 })).marked).to.equal(0);
    const search = new KnexConversationRecallSearchRepository(knex);
    expect(await search.searchLexical({ userId: 'user-1', defaultEnabled: true, limit: 10, query: 'docker' })).to.deep.equal([]);
    expect(await search.searchSemantic({ userId: 'user-1', defaultEnabled: true, limit: 10, generationId: GENERATION_ID,
      embeddingSpaceKey: SPACE_KEY, embedding: [1, 0], dimension: 2, minSimilarity: 0.99 })).to.deep.equal([]);
    const canonical = new KnexConversationRecallCanonicalRepository(knex, tokens);
    expect((await canonical.getRecentConversations({ userId: 'user-1', defaultEnabled: true, limit: 10 })).conversations).to.deep.equal([]);
    expect(await canonical.getConversationHistory({ userId: 'user-1', defaultEnabled: true, conversationId, maxMessages: 10, maximumTokens: 1000 })).to.be.null;
    expect(await canonical.getRecapSourcePage({ userId: 'user-1', defaultEnabled: true, conversationId, limit: 10 })).to.be.null;
    expect(await canonical.hydrateCandidate({ userId: 'user-1', defaultEnabled: true, conversationId, chunkId,
      startSequence: 1, endSequence: 2, maximumTokens: 1000 })).to.be.null;
  });

  it("excludes the active conversation from lexical and semantic candidates", async () => {
    const id = "20000000-0000-0000-0000-000000000010";
    await insertChunk(id, "User: redis hostname is redis-primary", [1, 0]);
    const repository = new KnexConversationRecallSearchRepository(knex);
    const common = {
      defaultEnabled: true,
      limit: 10,
      userId: "user-1",
      activeContext: {
        conversationId: "10000000-0000-0000-0000-000000000001",
      },
    };

    expect(await repository.searchLexical({ ...common, query: "redis hostname" })).to.deep.equal([]);
    expect(await repository.searchSemantic({
      ...common,
      generationId: GENERATION_ID,
      embeddingSpaceKey: SPACE_KEY,
      embedding: [1, 0],
      dimension: 2,
      minSimilarity: 0.99,
    })).to.deep.equal([]);
  });

  it("searches older active-conversation chunks while excluding represented working-context chunks", async () => {
    const olderChunkId = "20000000-0000-0000-0000-000000000011";
    const recentChunkId = "20000000-0000-0000-0000-000000000012";
    const olderMessageId = "30000000-0000-0000-0000-000000000011";
    const recentMessageId = "30000000-0000-0000-0000-000000000012";
    await knex("messages").insert([
      {
        id: olderMessageId,
        conversationId: "10000000-0000-0000-0000-000000000001",
        sequence: 1,
        role: "assistant",
        content: JSON.stringify([{ type: "text", text: "The Redis hostname was redis-primary." }]),
        timestamp: new Date("2026-01-01T00:00:01Z"),
      },
      {
        id: recentMessageId,
        conversationId: "10000000-0000-0000-0000-000000000001",
        sequence: 2,
        role: "user",
        content: JSON.stringify([{ type: "text", text: "What Redis hostname did we use?" }]),
        timestamp: new Date("2026-01-02T00:00:01Z"),
      },
    ]);
    await insertChunk(olderChunkId, "Assistant: The Redis hostname was redis-primary.", [1, 0]);
    await insertChunk(recentChunkId, "User: What Redis hostname did we use?", [1, 0]);
    await knex("conversation_recall_chunk_sources").insert([
      {
        chunkId: olderChunkId,
        messageId: olderMessageId,
        ordinal: 0,
        sequence: 1,
        role: "assistant",
        messageTimestamp: new Date("2026-01-01T00:00:01Z"),
        contentHash: hashConversationRecallText("The Redis hostname was redis-primary."),
        startOffset: 0,
        endOffset: "The Redis hostname was redis-primary.".length,
      },
      {
        chunkId: recentChunkId,
        messageId: recentMessageId,
        ordinal: 0,
        sequence: 2,
        role: "user",
        messageTimestamp: new Date("2026-01-02T00:00:01Z"),
        contentHash: hashConversationRecallText("What Redis hostname did we use?"),
        startOffset: 0,
        endOffset: "What Redis hostname did we use?".length,
      },
    ]);
    await knex("conversation_recall_chunks").where({ id: olderChunkId }).update({ sourceCount: 1 });
    await knex("conversation_recall_chunks").where({ id: recentChunkId }).update({ sourceCount: 1 });

    const repository = new KnexConversationRecallSearchRepository(knex);
    const common = {
      defaultEnabled: true,
      limit: 10,
      userId: "user-1",
      activeContext: {
        conversationId: "10000000-0000-0000-0000-000000000001",
        workingContextMessageIds: [
          recentMessageId,
          ...Array.from({ length: 1_100 }, (_, index) => `missing-message-${index}`),
        ],
      },
    };

    const lexical = await repository.searchLexical({ ...common, query: "Redis hostname" });
    expect(lexical.map(candidate => candidate.chunk.id)).to.deep.equal([olderChunkId]);
    const semantic = await repository.searchSemantic({
      ...common,
      generationId: GENERATION_ID,
      embeddingSpaceKey: SPACE_KEY,
      embedding: [1, 0],
      dimension: 2,
      minSimilarity: 0.99,
    });
    expect(semantic.map(candidate => candidate.chunk.id)).to.deep.equal([olderChunkId]);

    const knownEmpty = await repository.searchLexical({
      ...common,
      activeContext: {
        conversationId: "10000000-0000-0000-0000-000000000001",
        workingContextMessageIds: [],
      },
      query: "Redis hostname",
    });
    expect(knownEmpty.map(candidate => candidate.chunk.id)).to.have.members([olderChunkId, recentChunkId]);
  });

  it("builds PostgreSQL lexical queries with bounded OR-token semantics", () => {
    expect(buildPostgresConversationRecallWebsearchQuery("Redis problem hostname fixed Redis connection configuration"))
      .to.equal('"redis" OR "problem" OR "hostname" OR "fixed" OR "connection" OR "configuration"');
    expect(buildPostgresConversationRecallWebsearchQuery("   ")).to.be.undefined;
  });

  it("binds PostgreSQL working-context IDs as one array predicate", async () => {
    const postgresKnex = createKnex({ client: "pg" });
    try {
      const repository = new KnexConversationRecallSearchRepository(postgresKnex);
      const query = postgresKnex("conversation_recall_chunks as c").select("c.id");
      const applyActiveContextFilter = Reflect.get(repository, "applyActiveContextFilter") as (
        queryBuilder: Knex.QueryBuilder,
        input: {
          activeContext: {
            conversationId: string;
            workingContextMessageIds: readonly string[];
          };
        },
      ) => void;
      const messageIds = ["message-1", "message-2"];

      applyActiveContextFilter.call(repository, query, {
        activeContext: {
          conversationId: "conversation-1",
          workingContextMessageIds: messageIds,
        },
      });

      const compiled = query.toSQL();
      expect(compiled.sql).to.include("ANY(?::text[])");
      expect(compiled.bindings).to.deep.include(messageIds);
      expect(compiled.sql).not.to.include("message-1");
    } finally {
      await postgresKnex.destroy();
    }
  });

  it("maps existing and future FTS rows across upgrade, vacuum, cascade and rollback", async () => {
    const first = "20000000-0000-0000-0000-000000000002";
    const second = "20000000-0000-0000-0000-000000000003";
    await insertChunk(first, "User: old topic", [1, 0]);
    await searchKeys.up(knex);
    expect(await knex("conversation_recall_fts_keys").pluck("chunkId")).to.deep.equal([first]);
    await insertChunk(second, "User: new topic", [1, 0]);
    await knex.raw("VACUUM");
    await knex("conversation_recall_chunks").where({ id: first }).del();
    expect(await knex("conversation_recall_fts").pluck("chunkId")).to.deep.equal([second]);
    expect(await knex("conversation_recall_fts_keys").pluck("chunkId")).to.deep.equal([second]);
    await searchKeys.down(knex);
    await searchKeys.up(knex);
    await knex("conversations").where({ id: "10000000-0000-0000-0000-000000000001" }).del();
    expect(await knex("conversation_recall_fts")).to.deep.equal([]);
    expect(await knex("conversation_recall_fts_keys")).to.deep.equal([]);
    await searchKeys.down(knex);
  });

  it("excludes opted-out conversations before cleanup and before embedding dispatch", async () => {
    await insertChunk("20000000-0000-0000-0000-000000000002", "User: example", [1, 0]);
    await knex("conversation_recall_embeddings").update({ status: "pending", nextAttemptAt: new Date(0) });
    const repo = new KnexConversationRecallIndexRepository(knex, new KnexConversationRecallMutationRecorder());
    const batch = { generationId: GENERATION_ID, model: "model", limit: 1, leaseDurationMs: 60000, now: new Date() };
    expect(await repo.claimPendingEmbeddings({ ...batch, defaultEnabled: false })).to.deep.equal([]);
    const [lease] = await repo.claimPendingEmbeddings({ ...batch, defaultEnabled: true });
    expect(lease.embeddingSpaceKey).to.equal(SPACE_KEY);
    expect(await repo.canProcessEmbedding(lease, true)).to.equal(true);
    await knex("conversation_recall_preferences").insert({ userId: "user-1", enabled: false });
    expect(await repo.canProcessEmbedding(lease, true)).to.equal(false);
  });

  it("resumes bounded SQLite cleanup after restart and respects a new opt-in between batches", async () => {
    await searchKeys.up(knex);
    const id = "20000000-0000-0000-0000-000000000002";
    await insertChunk(id, "User: projected text", [1, 0]);
    const template = await knex("conversation_recall_chunks").first();
    for (let i = 1; i <= 260; i += 20) {
      await knex("conversation_recall_chunks").insert(Array.from({ length: 20 }, (_, n) => ({
        ...template, id: "extra-" + (i + n), startSequence: i + n + 2, endSequence: i + n + 2,
      })));
    }
    const repository = () => new KnexConversationRecallIndexRepository(knex, new KnexConversationRecallMutationRecorder());
    expect(await repository().deleteUnneededProjections(false, 1)).to.equal(0);
    expect(await knex("conversation_recall_chunks")).to.be.an("array").with.lengthOf(5);
    expect(await knex("conversation_recall_index_state").first()).to.include({
      activeLexicalRevision: null, activeSemanticRevision: null, fullRebuildRequired: 1,
    });
    expect(await repository().deleteUnneededProjections(true, 1)).to.equal(0);
    expect(await knex("conversation_recall_chunks")).to.be.an("array").with.lengthOf(5);
    expect(await repository().deleteUnneededProjections(false, 1)).to.equal(1);
    expect(await knex("conversation_recall_fts_keys")).to.deep.equal([]);
    expect(await knex("conversation_recall_index_state")).to.deep.equal([]);
  });

  it("removes FTS and projections when the canonical conversation is deleted", async () => {
    const id = "20000000-0000-0000-0000-000000000002";
    await insertChunk(id, "User: exact_identifier_42", [1, 0]);
    await knex("conversations").where({ id: "10000000-0000-0000-0000-000000000001" }).del();

    expect(await knex("conversation_recall_chunks")).to.deep.equal([]);
    expect(await knex("conversation_recall_embeddings")).to.deep.equal([]);
    expect(await knex("conversation_recall_fts")).to.deep.equal([]);
  });

  it("streams rebuilds, then reuses exactly the unchanged prefix through appends, edits and voice insertions", async () => {
    const conversationId = "10000000-0000-0000-0000-000000000001";
    const recorder = new KnexConversationRecallMutationRecorder();
    const repository = new KnexConversationRecallIndexRepository(knex, recorder);
    const config = sinon.createStubInstance(ConfigService);
    config.getOptional.withArgs("conversationRecall.search.semantic.mode").returns("disabled");
    const worker = new ConversationRecallIndexingWorkerImpl(repository, tokens,
      sinon.createStubInstance(EmbeddingServiceImpl), config, sinon.createStubInstance(WinstonLoggerService),
      sinon.createStubInstance(TelemetryMetricsService));
    const loaded: number[] = [];
    let servedDuringRebuild = false;
    knex.on("query-response", (rows: unknown, query: { sql: string }) => {
      if (!query.sql.includes("from `messages`") || !Array.isArray(rows)) return;
      loaded.push(rows.length);
      if (loaded.length === 1) setImmediate(() => { servedDuringRebuild = true; });
    });
    const verify = async (maximumRead: number) => {
      loaded.length = 0;
      const cycle = await worker.runCycle(new Date(Date.now() + 1_000));
      expect(cycle).to.include({ lexicalPublished: 1, failed: 0, staleCompletions: 0 });
      expect(Math.max(...loaded)).to.be.at.most(128);
      expect(loaded.reduce((sum, size) => sum + size, 0)).to.be.at.most(maximumRead);
      const canonical = await repository.getCanonicalConversation(conversationId);
      const expected = buildConversationRecallChunks({ ...canonical!, tokens });
      const actual = await repository.getActiveChunks(conversationId);
      expect(actual.map(chunk => chunk.contentHash)).to.deep.equal(expected.map(chunk => chunk.contentHash));
      const state = await knex("conversation_recall_index_state").where({ conversationId }).first();
      const sources = await knex("conversation_recall_revision_chunks as r")
        .join("conversation_recall_chunk_sources as s", "s.chunkId", "r.chunkId")
        .where({ "r.conversationId": conversationId, "r.revision": state.activeLexicalRevision })
        .orderBy("r.ordinal").orderBy("s.ordinal").select("s.messageId", "s.contentHash", "s.startOffset", "s.endOffset");
      expect(sources).to.deep.equal(expected.flatMap(chunk => chunk.sources.map(({ messageId, contentHash, startOffset, endOffset }) =>
        ({ messageId, contentHash, startOffset, endOffset }))));
      return actual;
    };
    const content = (text: string) => JSON.stringify([{ type: "text", text }]);
    const row = (sequence: number) => ({ id: "m-" + sequence, conversationId, sequence,
      role: sequence % 2 ? "user" : "assistant", content: content("Message " + sequence) });
    await knex.batchInsert("messages", Array.from({ length: 1_000 }, (_, i) => row(i + 1)), 100);
    const initial = await verify(1_000);
    expect(servedDuringRebuild).to.equal(true);
    await knex.transaction(async trx => {
      await trx("messages").insert(row(1_001));
      await recorder.markDirty(trx, { conversationId, dirtyFromSequence: 1_001 });
    });
    const appended = await verify(64);
    expect(appended[0].id).to.equal(initial[0].id);
    // Keep the first excerpt byte-identical while changing the full source hash.
    const prefix = Array.from({ length: 900 }, (_, i) => "value" + i).join(" ");
    for (const ending of ["initial", "changed"]) {
      await knex.transaction(async trx => {
        await trx("messages").where({ sequence: 1001 }).update({ content: content(prefix + " " + ending) });
        await recorder.markDirty(trx, { conversationId, dirtyFromSequence: 1001 });
      });
      await verify(80);
    }
    await knex.transaction(async trx => {
      await trx("messages").where({ sequence: 1001 }).update({ content: content("Message 1001") });
      await recorder.markDirty(trx, { conversationId, dirtyFromSequence: 1001 });
    });
    await verify(80);
    await knex.transaction(async trx => {
      await trx("messages").where({ sequence: 997 }).update({ content: content("Changed correction") });
      await recorder.markDirty(trx, { conversationId, dirtyFromSequence: 997 });
      await trx("messages").where({ sequence: 951 }).update({ content: "[]" });
      await recorder.markDirty(trx, { conversationId, dirtyFromSequence: 951 });
    });
    await verify(110);
    await knex.transaction(async trx => {
      await trx("messages").where("sequence", ">=", 980).increment("sequence", 2000);
      await trx("messages").where("sequence", ">=", 2980).decrement("sequence", 1999);
      await trx("messages").insert({ ...row(980), id: "voice", role: "user", content: content("Inserted before speech") });
      await recorder.markDirty(trx, { conversationId, dirtyFromSequence: 980 });
    });
    await verify(90);
    await knex.transaction(async trx => {
      await trx("conversations").where({ id: conversationId }).update({ title: "New title" });
      await recorder.markDirty(trx, { conversationId, fullRebuildRequired: true });
    });
    await verify(1_002);
    await knex.transaction(async trx => {
      await trx("messages").where({ conversationId }).del();
      await recorder.markDirty(trx, { conversationId, fullRebuildRequired: true });
    });
    expect(await verify(0)).to.be.empty;
  });

  it("keeps a staged batch invisible when a newer edit invalidates the worker", async () => {
    const conversationId = "10000000-0000-0000-0000-000000000001";
    const recorder = new KnexConversationRecallMutationRecorder();
    const repository = new KnexConversationRecallIndexRepository(knex, recorder);
    await knex("messages").insert({ id: "m", conversationId, role: "user", sequence: 1,
      content: JSON.stringify([{ type: "text", text: "Original" }]) });
    const claim = (offset: number) => repository.claimDirtyConversations({
      defaultEnabled: true, limit: 1, leaseDurationMs: 60_000, now: new Date(Date.now() + offset),
      chunkerVersion: 2, projectionSchemaVersion: 2, extractionPolicyVersion: 1,
    });
    const [lease] = await claim(1000);
    const drafts = buildConversationRecallChunks({ ...(await repository.getCanonicalConversation(conversationId))!, tokens });
    async function* interrupted() {
      yield drafts;
      expect(await repository.getActiveChunks(conversationId)).to.be.empty;
      await knex.transaction(async trx => {
        await trx("messages").where({ id: "m" }).update({ content: JSON.stringify([{ type: "text", text: "Replacement" }]) });
        await recorder.markDirty(trx, { conversationId, dirtyFromSequence: 1 });
      });
    }
    const publication = { lease, chunks: [], reusedChunkIds: [], publishedAt: new Date(),
      generationId: GENERATION_ID, embeddingSpaceKey: SPACE_KEY, embeddingModel: "model" };
    expect(await repository.publishLexicalRevision({ ...publication,
      rebuild: { prefixLength: 0, chunks: interrupted(), signal: new AbortController().signal },
    })).to.equal(false);
    expect(await repository.getActiveChunks(conversationId)).to.be.empty;
    expect(await knex("conversation_recall_embeddings")).to.be.empty;
    const [retry] = await claim(65_000);
    const replacement = buildConversationRecallChunks({ ...(await repository.getCanonicalConversation(conversationId))!, tokens });
    expect(await repository.publishLexicalRevision({ ...publication, lease: retry, chunks: replacement })).to.equal(true);
    expect((await repository.getActiveChunks(conversationId))[0].body).to.equal("User: Replacement");
    expect(await knex("conversation_recall_embeddings")).to.have.length(1);
  });

  it("claims clean projections when a production policy version changes", async () => {
    const repository = new KnexConversationRecallIndexRepository(knex, new KnexConversationRecallMutationRecorder());

    const leases = await repository.claimDirtyConversations({
      defaultEnabled: true,
      limit: 1,
      leaseDurationMs: 60_000,
      now: new Date(Date.now() + 60_000),
      chunkerVersion: 2,
      projectionSchemaVersion: 1,
      extractionPolicyVersion: 1,
    });

    expect(leases).to.have.length(1);
    expect(leases[0].fullRebuildRequired).to.equal(true);
    expect(leases[0].chunkerVersion).to.equal(2);
  });

  it("creates pending projections for an already-published lexical revision when the embedding model changes", async () => {
    const id = "20000000-0000-0000-0000-000000000003";
    await insertChunk(id, "User: switch semantic model", [1, 0]);
    const repository = new KnexConversationRecallIndexRepository(knex, new KnexConversationRecallMutationRecorder());
    const replacementSpaceKey = `es_${"3".repeat(64)}`;
    const replacementGenerationId = "00000000-0000-0000-0000-000000000202";
    await knex("embedding_spaces").insert({
      key: replacementSpaceKey, profileId: "replacement", provider: "test", providerModel: "new-model", dimension: 3,
      modality: "text", metric: "cosine", normalization: "provider", documentProfile: "document",
      queryProfile: "query", profileVersion: 1, definitionHash: "3".repeat(64),
    });
    await knex("embedding_projection_generations").insert({
      id: replacementGenerationId, feature: "conversation-recall", scopeKey: "primary", profileId: "replacement",
      embeddingSpaceKey: replacementSpaceKey, sourceSchemaVersion: 2, chunkerVersion: 2, projectionVersion: 1,
      status: "building", requiredCount: 0, readyCount: 0, failedCount: 0,
    });

    const reconciled = await repository.reconcileEmbeddingProjections({
      defaultEnabled: true,
      generationId: replacementGenerationId,
      embeddingSpaceKey: replacementSpaceKey,
      model: "new-model",
      limit: 10,
      now: new Date(),
    });

    expect(reconciled).to.equal(1);
    const projection = await knex("conversation_recall_embeddings").where({ chunkId: id, generationId: replacementGenerationId }).first();
    expect(projection).to.include({ model: "new-model", status: "pending", dimension: null });
  });

  it("continues past a page containing only excluded sensitive history", async () => {
    await knex("messages").insert([
      {
        id: "30000000-0000-0000-0000-000000000001",
        conversationId: "10000000-0000-0000-0000-000000000001",
        sequence: 1,
        role: "user",
        content: JSON.stringify([{ type: "text", text: "The safe earlier message" }]),
        timestamp: new Date("2026-01-01T00:00:01Z"),
      },
      {
        id: "30000000-0000-0000-0000-000000000002",
        conversationId: "10000000-0000-0000-0000-000000000001",
        sequence: 2,
        role: "user",
        content: JSON.stringify([{ type: "text", text: "api_key = sk-examplecredential123456789" }]),
        timestamp: new Date("2026-01-01T00:00:02Z"),
      },
    ]);
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);

    const firstPage = await repository.getConversationHistory({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      maxMessages: 1,
      maximumTokens: 100,
    });
    expect(firstPage?.messages).to.deep.equal([]);
    expect(firstPage?.nextBeforeSequence).to.equal(2);

    const secondPage = await repository.getConversationHistory({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      beforeSequence: firstPage?.nextBeforeSequence,
      maxMessages: 1,
      maximumTokens: 100,
    });
    expect(secondPage?.messages.map(message => message.sequence)).to.deep.equal([1]);
  });

  it("returns a continuation when the token budget omits older messages in the fetched page", async () => {
    await knex("messages").insert([1, 2, 3].map(sequence => ({
      id: `40000000-0000-0000-0000-00000000000${sequence}`,
      conversationId: "10000000-0000-0000-0000-000000000001",
      sequence,
      role: sequence % 2 === 0 ? "assistant" : "user",
      content: JSON.stringify([{ type: "text", text: `message ${sequence} has several words` }]),
      timestamp: new Date(`2026-01-01T00:00:0${sequence}Z`),
    })));
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);

    const page = await repository.getConversationHistory({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      maxMessages: 3,
      maximumTokens: 7,
    });

    expect(page?.messages.map(message => message.sequence)).to.deep.equal([3]);
    expect(page?.nextBeforeSequence).to.equal(3);
  });

  it("lists authorized date-window conversations by newest matching canonical message", async () => {
    const firstConversationId = "10000000-0000-0000-0000-000000000001";
    const secondConversationId = "10000000-0000-0000-0000-000000000002";
    const outsideConversationId = "10000000-0000-0000-0000-000000000003";
    const foreignConversationId = "10000000-0000-0000-0000-000000000004";
    await knex("conversations").insert([
      { id: secondConversationId, title: "Second match", createdAt: new Date("2026-01-01T00:00:00Z"), lastActivityAt: new Date("2026-08-01T00:00:00Z") },
      { id: outsideConversationId, title: "Outside", createdAt: new Date("2026-01-01T00:00:00Z"), lastActivityAt: new Date("2026-07-15T15:00:00Z") },
      { id: foreignConversationId, title: "Foreign", createdAt: new Date("2026-01-01T00:00:00Z"), lastActivityAt: new Date("2026-07-15T16:00:00Z") },
    ]);
    await knex("conversation_participants").insert([
      { conversationId: secondConversationId, userId: "user-1", participantType: "user" },
      { conversationId: outsideConversationId, userId: "user-1", participantType: "user" },
      { conversationId: foreignConversationId, userId: "user-2", participantType: "user" },
    ]);
    await knex("messages").insert([
      { id: "52000000-0000-0000-0000-000000000001", conversationId: firstConversationId, sequence: 1, role: "user", content: JSON.stringify([{ type: "text", text: "At the inclusive opening boundary" }]), timestamp: new Date("2026-07-15T12:00:00Z") },
      { id: "52000000-0000-0000-0000-000000000002", conversationId: secondConversationId, sequence: 1, role: "assistant", content: JSON.stringify([{ type: "text", text: "At the inclusive closing boundary" }]), timestamp: new Date("2026-07-15T14:00:00Z") },
      { id: "52000000-0000-0000-0000-000000000003", conversationId: outsideConversationId, sequence: 1, role: "user", content: JSON.stringify([{ type: "text", text: "Outside the requested date window" }]), timestamp: new Date("2026-07-14T23:59:59Z") },
      { id: "52000000-0000-0000-0000-000000000004", conversationId: foreignConversationId, sequence: 1, role: "user", content: JSON.stringify([{ type: "text", text: "Unauthorized matching evidence" }]), timestamp: new Date("2026-07-15T13:00:00Z") },
    ]);
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);
    const dateRange = {
      dateFrom: new Date("2026-07-15T12:00:00Z"),
      dateTo: new Date("2026-07-15T14:00:00Z"),
    };

    const firstPage = await repository.getRecentConversations({
      userId: "user-1",
      defaultEnabled: true,
      limit: 1,
      ...dateRange,
    });
    expect(firstPage.conversations.map(item => item.conversationId)).to.deep.equal([secondConversationId]);
    expect(firstPage.nextCursor).to.be.a("string");

    const secondPage = await repository.getRecentConversations({
      userId: "user-1",
      defaultEnabled: true,
      limit: 1,
      cursor: firstPage.nextCursor,
      ...dateRange,
    });
    expect(secondPage.conversations.map(item => item.conversationId)).to.deep.equal([firstConversationId]);
    await expect(repository.getRecentConversations({
      userId: "user-1",
      defaultEnabled: true,
      limit: 1,
      cursor: firstPage.nextCursor,
      dateFrom: dateRange.dateFrom,
      dateTo: new Date("2026-07-15T13:00:00Z"),
    })).to.be.rejectedWith(ConversationRecallValidationError, "does not match");
  });

  it("accepts legacy recent cursors only for unfiltered requests", async () => {
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);
    const legacyCursor = Buffer.from(JSON.stringify({
      activityAt: new Date("9999-01-01T00:00:00Z").toISOString(),
      id: "00000000-0000-0000-0000-000000000000",
    }), "utf8").toString("base64url");

    expect((await repository.getRecentConversations({
      userId: "user-1",
      defaultEnabled: true,
      limit: 5,
      cursor: legacyCursor,
    })).conversations).to.have.length(1);
    await expect(repository.getRecentConversations({
      userId: "user-1",
      defaultEnabled: true,
      limit: 5,
      cursor: legacyCursor,
      dateFrom: new Date("2026-01-01T00:00:00Z"),
    })).to.be.rejectedWith(ConversationRecallValidationError, "does not match");

    const malformedCursor = Buffer.from(JSON.stringify({
      version: 2,
      activityAt: new Date().toISOString(),
      id: { unexpected: true },
    }), "utf8").toString("base64url");
    await expect(repository.getRecentConversations({
      userId: "user-1",
      defaultEnabled: true,
      limit: 5,
      cursor: malformedCursor,
    })).to.be.rejectedWith(ConversationRecallValidationError, "Invalid conversation recall cursor");
  });

  it("creates the canonical message date-window index", async () => {
    const indexes = await knex.raw("PRAGMA index_info('messages_conversation_role_timestamp_idx')") as Array<{ name: string }>;
    expect(indexes.map(index => index.name)).to.deep.equal(["conversationId", "role", "timestamp"]);
  });

  it("pages authorized recap sources while excluding sensitive canonical text", async () => {
    await knex("messages").insert([
      {
        id: "50000000-0000-0000-0000-000000000001",
        conversationId: "10000000-0000-0000-0000-000000000001",
        sequence: 1,
        role: "user",
        content: JSON.stringify([{ type: "text", text: "Use redis-primary for local Redis." }]),
        timestamp: new Date("2026-01-01T00:00:01Z"),
      },
      {
        id: "50000000-0000-0000-0000-000000000002",
        conversationId: "10000000-0000-0000-0000-000000000001",
        sequence: 2,
        role: "user",
        content: JSON.stringify([{ type: "text", text: "api_key = sk-examplecredential123456789" }]),
        timestamp: new Date("2026-01-01T00:00:02Z"),
      },
      {
        id: "50000000-0000-0000-0000-000000000003",
        conversationId: "10000000-0000-0000-0000-000000000001",
        sequence: 3,
        role: "assistant",
        content: JSON.stringify([{ type: "text", text: "The hostname change fixed the connection." }]),
        timestamp: new Date("2026-01-01T00:00:03Z"),
      },
    ]);
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);

    const first = await repository.getRecapSourcePage({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      limit: 2,
    });
    const second = await repository.getRecapSourcePage({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      afterSequence: first?.nextAfterSequence,
      limit: 2,
    });

    expect(first?.messages.map(message => message.messageId)).to.deep.equal(["50000000-0000-0000-0000-000000000001"]);
    expect(first?.nextAfterSequence).to.equal(2);
    expect(second?.messages.map(message => message.messageId)).to.deep.equal(["50000000-0000-0000-0000-000000000003"]);
    expect(await repository.getRecapSourcePage({
      userId: "user-2",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      limit: 2,
    })).to.be.null;
  });

  it("reauthorizes cited recap evidence and rejects edits or preference changes", async () => {
    const messageId = "51000000-0000-0000-0000-000000000001";
    const text = "Use redis-primary for local Redis.";
    await knex("messages").insert({
      id: messageId,
      conversationId: "10000000-0000-0000-0000-000000000001",
      sequence: 1,
      role: "user",
      content: JSON.stringify([{ type: "text", text }]),
      timestamp: new Date("2026-01-01T00:00:01Z"),
    });
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);
    const page = await repository.getRecapSourcePage({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      limit: 10,
    });
    expect(page).to.not.be.null;
    const sources = [{
      conversationId: page!.conversationId,
      title: page!.title,
      createdAt: page!.createdAt,
      lastActivityAt: page!.lastActivityAt,
      messages: page!.messages,
    }];
    const citation = [{ messageId, quote: "redis-primary" }];

    expect(await repository.revalidateRecapSources({
      userId: "user-1",
      defaultEnabled: true,
      conversations: sources,
      citations: citation,
    })).to.have.length(1);

    await knex("messages").where({ id: messageId }).update({
      content: JSON.stringify([{ type: "text", text: "Use cache.internal for local Redis." }]),
    });
    expect(await repository.revalidateRecapSources({
      userId: "user-1",
      defaultEnabled: true,
      conversations: sources,
      citations: citation,
    })).to.be.null;

    await knex("conversation_recall_preferences").insert({ userId: "user-1", enabled: false });
    expect(await repository.revalidateRecapSources({
      userId: "user-1",
      defaultEnabled: true,
      conversations: sources,
      citations: citation,
    })).to.be.null;
  });

  it("loads and revalidates only canonical recap messages inside the inclusive date range", async () => {
    const conversationId = "10000000-0000-0000-0000-000000000001";
    const inRangeId = "53000000-0000-0000-0000-000000000001";
    const dateFrom = new Date("2026-07-15T12:00:00Z");
    const dateTo = new Date("2026-07-15T13:00:00Z");
    await knex("messages").insert([
      { id: "53000000-0000-0000-0000-000000000000", conversationId, sequence: 1, role: "user", content: JSON.stringify([{ type: "text", text: "Before the date window" }]), timestamp: new Date("2026-07-15T11:59:59Z") },
      { id: inRangeId, conversationId, sequence: 2, role: "assistant", content: JSON.stringify([{ type: "text", text: "Inside the date window" }]), timestamp: dateFrom },
      { id: "53000000-0000-0000-0000-000000000002", conversationId, sequence: 3, role: "user", content: JSON.stringify([{ type: "text", text: "At the closing boundary" }]), timestamp: dateTo },
      { id: "53000000-0000-0000-0000-000000000003", conversationId, sequence: 4, role: "assistant", content: JSON.stringify([{ type: "text", text: "After the date window" }]), timestamp: new Date("2026-07-15T13:00:01Z") },
    ]);
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);
    const page = await repository.getRecapSourcePage({
      userId: "user-1",
      defaultEnabled: true,
      conversationId,
      limit: 10,
      dateFrom,
      dateTo,
    });

    expect(page?.messages.map(message => message.messageId)).to.deep.equal([
      inRangeId,
      "53000000-0000-0000-0000-000000000002",
    ]);
    const sources = [{
      conversationId: page!.conversationId,
      title: page!.title,
      createdAt: page!.createdAt,
      lastActivityAt: page!.lastActivityAt,
      messages: page!.messages,
    }];
    expect(await repository.revalidateRecapSources({
      userId: "user-1",
      defaultEnabled: true,
      conversations: sources,
      citations: [{ messageId: inRangeId, quote: "Inside" }],
      dateFrom,
      dateTo,
    })).to.have.length(1);

    await knex("messages").where({ id: inRangeId }).update({ timestamp: new Date("2026-07-15T13:00:01Z") });
    expect(await repository.revalidateRecapSources({
      userId: "user-1",
      defaultEnabled: true,
      conversations: sources,
      citations: [{ messageId: inRangeId, quote: "Inside" }],
      dateFrom,
      dateTo,
    })).to.be.null;
  });

  it("validates undated assistant text without losing the dated owner statement or inventing a date", async () => {
    const conversationId = "10000000-0000-0000-0000-000000000001";
    const chunkId = "60000000-0000-0000-0000-000000000003";
    const user = "Inspect the oxygen tanks.";
    const reply = "Okay.";
    const timestamp = new Date("2026-12-01T10:00:00Z");
    const body = `User: ${user}\n\nAssistant: ${reply}`;
    await insertChunk(chunkId, body, [1, 0]);
    await knex("conversation_recall_chunks").where({ id: chunkId }).update({
      sourceCount: 2,
      contentHash: hashConversationRecallText(`Conversation: Docker deployment\n\n${body}`),
    });
    for (const [ordinal, text] of [user, reply].entries()) {
      const messageId = "60000000-0000-0000-0000-00000000001" + ordinal;
      const sequence = ordinal + 1;
      const role = ordinal ? "assistant" : "user";
      await knex("messages").insert({
        id: messageId, conversationId, sequence, role,
        content: JSON.stringify([{ type: "text", text }]),
        timestamp: ordinal ? null : timestamp,
      });
      await knex("conversation_recall_chunk_sources").insert({
        chunkId, messageId, ordinal, sequence, role,
        messageTimestamp: ordinal ? new Date(0) : timestamp,
        contentHash: hashConversationRecallText(text),
        startOffset: 0, endOffset: text.length,
      });
    }
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);
    const read = () => repository.hydrateCandidate({
      userId: "user-1", defaultEnabled: true, conversationId, chunkId,
      startSequence: 1, endSequence: 2, maximumTokens: 100,
    });
    const result = await read();
    expect(result?.messages.map(message => message.text)).to.deep.equal([user]);
    expect(result?.messages[0].createdAt).to.deep.equal(timestamp);
    await knex("messages").where({ conversationId, role: "assistant" }).update({ timestamp });
    expect(await read()).to.be.null;
    await knex("messages").where({ conversationId }).update({ timestamp: null });
    expect(await read()).to.be.null;
  });

  it("hydrates only the exact canonical span represented by a recall chunk", async () => {
    const messageId = "60000000-0000-0000-0000-000000000001";
    const chunkId = "60000000-0000-0000-0000-000000000002";
    const timestamp = new Date("2026-01-01T00:00:01Z");
    const text = "Earlier unrelated explanation. The Redis hostname was redis-primary. Later unrelated explanation.";
    const startOffset = text.indexOf("The Redis");
    const endOffset = startOffset + "The Redis hostname was redis-primary.".length;
    const body = `Assistant: ${text.slice(startOffset, endOffset)}`;
    const embeddingText = `Conversation: Docker deployment\n\n${body}`;
    await knex("messages").insert({
      id: messageId,
      conversationId: "10000000-0000-0000-0000-000000000001",
      sequence: 1,
      role: "assistant",
      content: JSON.stringify([{ type: "text", text }]),
      timestamp,
    });
    await knex("conversation_recall_chunks").insert({
      id: chunkId,
      conversationId: "10000000-0000-0000-0000-000000000001",
      chunkerVersion: 2,
      projectionSchemaVersion: 2,
      extractionPolicyVersion: 1,
      startSequence: 1,
      endSequence: 1,
      startedAt: timestamp,
      endedAt: timestamp,
      title: "Docker deployment",
      body,
      embeddingText,
      tokenCount: 8,
      contentHash: hashConversationRecallText(embeddingText),
      sourceCount: 1,
    });
    await knex("conversation_recall_chunk_sources").insert({
      chunkId,
      messageId,
      ordinal: 0,
      sequence: 1,
      role: "assistant",
      messageTimestamp: timestamp,
      contentHash: hashConversationRecallText(text),
      startOffset,
      endOffset,
    });
    await knex("conversation_recall_revision_chunks").insert({
      conversationId: "10000000-0000-0000-0000-000000000001",
      revision: 1,
      ordinal: 0,
      chunkId,
    });
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);

    const result = await repository.hydrateCandidate({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      chunkId,
      startSequence: 1,
      endSequence: 1,
      maximumTokens: 100,
    });
    expect(result?.messages[0]).to.include({ text: "The Redis hostname was redis-primary.", excerpted: true });
    expect(result?.messages[0]).to.not.have.property("text", text);

    await knex("conversation_recall_chunk_sources").where({ chunkId }).update({ startOffset: startOffset + 1 });
    expect(await repository.hydrateCandidate({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      chunkId,
      startSequence: 1,
      endSequence: 1,
      maximumTokens: 100,
    })).to.be.null;
  });

  it("continues backward through one oversized message with a validated cursor", async () => {
    const text = `${Array.from({ length: 30 }, (_, index) => `word${index}`).join(" ")} redis-primary`;
    await knex("messages").insert({
      id: "70000000-0000-0000-0000-000000000001",
      conversationId: "10000000-0000-0000-0000-000000000001",
      sequence: 1,
      role: "assistant",
      content: JSON.stringify([{ type: "text", text }]),
      timestamp: new Date("2026-01-01T00:00:01Z"),
    });
    const repository = new KnexConversationRecallCanonicalRepository(knex, tokens);
    const fragments: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await repository.getConversationHistory({
        userId: "user-1",
        defaultEnabled: true,
        conversationId: "10000000-0000-0000-0000-000000000001",
        cursor,
        maxMessages: 1,
        maximumTokens: 8,
      });
      expect(page?.messages).to.have.length(1);
      fragments.unshift(page!.messages[0].text);
      cursor = page?.nextCursor;
    } while (cursor);

    expect(fragments.join(" ")).to.equal(text);
    const initial = await repository.getConversationHistory({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      maxMessages: 1,
      maximumTokens: 8,
    });
    const cursorPayload = JSON.parse(Buffer.from(initial!.nextCursor!, "base64url").toString("utf8"));
    const tamperedCursor = Buffer.from(JSON.stringify({ ...cursorPayload, endOffset: text.length + 1 }), "utf8").toString("base64url");
    await expect(repository.getConversationHistory({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      cursor: tamperedCursor,
      maxMessages: 1,
      maximumTokens: 8,
    })).to.be.rejectedWith("Conversation history cursor is stale");

    await knex("conversations").insert({
      id: "10000000-0000-0000-0000-000000000002",
      title: "Another conversation",
      createdAt: new Date(),
      lastActivityAt: new Date(),
    });
    await knex("conversation_participants").insert({
      conversationId: "10000000-0000-0000-0000-000000000002",
      userId: "user-1",
      participantType: "user",
    });
    await expect(repository.getConversationHistory({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000002",
      cursor: initial!.nextCursor,
      maxMessages: 1,
      maximumTokens: 8,
    })).to.be.rejectedWith("Invalid conversation history cursor");

    expect(await repository.getConversationHistory({
      userId: "user-2",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      cursor: initial!.nextCursor,
      maxMessages: 1,
      maximumTokens: 8,
    })).to.be.null;

    await knex("messages").where({ id: "70000000-0000-0000-0000-000000000001" }).update({
      content: JSON.stringify([{ type: "text", text: `${text} edited` }]),
    });
    await expect(repository.getConversationHistory({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      cursor: initial!.nextCursor,
      maxMessages: 1,
      maximumTokens: 8,
    })).to.be.rejectedWith("Conversation history cursor is stale");

    await expect(repository.getConversationHistory({
      userId: "user-1",
      defaultEnabled: true,
      conversationId: "10000000-0000-0000-0000-000000000001",
      beforeSequence: 1,
      cursor: initial?.nextCursor,
      maxMessages: 1,
      maximumTokens: 8,
    })).to.be.rejectedWith("cursor and beforeSequence cannot be used together");
  });

  it("retains shared projections until the final enabled participant disables recall", async () => {
    const chunkId = "50000000-0000-0000-0000-000000000001";
    await insertChunk(chunkId, "User: shared deployment decision", [1, 0]);
    await knex("conversation_participants").insert({
      conversationId: "10000000-0000-0000-0000-000000000001",
      userId: "user-2",
      participantType: "user",
    });
    await knex("conversation_recall_preferences").insert({ userId: "user-1", enabled: false });
    const repository = new KnexConversationRecallIndexRepository(knex, new KnexConversationRecallMutationRecorder());

    expect(await repository.deleteUnneededProjections(true, 10)).to.equal(0);
    expect(await knex("conversation_recall_chunks").where({ id: chunkId }).first()).to.not.be.undefined;

    await knex("conversation_recall_preferences").insert({ userId: "user-2", enabled: false });
    expect(await repository.deleteUnneededProjections(true, 10)).to.equal(1);
    expect(await knex("conversation_recall_chunks").where({ id: chunkId }).first()).to.be.undefined;
    expect(await knex("conversation_recall_index_state").where({ conversationId: "10000000-0000-0000-0000-000000000001" }).first()).to.be.undefined;
  });
});
