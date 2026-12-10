import { up as addCognition } from '../../db/knex/migrations/memories/20261208000100_add_cognitive_memory.js';
import { addProjectContextSchema } from '../../ProjectContextSchema.test.fixture.js';
import { expect } from "chai";
import createKnex, { Knex } from "knex";
import { up as createMemoriesTable } from "../../db/knex/migrations/memories/20250623010539_create_memories_table.js";
import { KnexMemoryDao } from "./KnexMemoryDao.js";
import { computeMemoryContentHash } from "../../../../domain/services/memory/MemoryPolicy.js";
import { MemoryMapper } from "../../../../application/mappers/memories/MemoryMapper.js";
import { Memory } from "../../../../domain/models/memories/Memory.js";

describe("KnexMemoryDao", () => {
  let knex: Knex;
  let dao: KnexMemoryDao;

  beforeEach(async () => {
    knex = createKnex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });

    await knex.raw("PRAGMA foreign_keys = ON");
    await knex.schema.createTable("users", (table) => {
      table.string("id").primary();
    });
    await createMemoriesTable(knex);
    await addProjectContextSchema(knex);
    if (!await knex.schema.hasTable('messages')) await knex.schema.createTable('messages', t => { t.uuid('id').primary(); t.text('content'); t.string('role'); t.string('conversationId'); });
    await knex.schema.createTable('memory_embeddings', t => t.uuid('memoryId'));
    await addCognition(knex);
    await knex("users").insert([
      { id: "user-1" },
      { id: "user-2" },
    ]);

    dao = new KnexMemoryDao(knex);
  });

  afterEach(async () => knex.destroy());

  it("isolates baseline, ranking, mutations and deduplication while retaining owner management", async () => {
    const now = new Date();
    await knex('projects').insert([
      { id: 'default', userId: 'user-1', name: 'Default', memoryMode: 'default', createdAt: now, updatedAt: now },
      { id: 'a', userId: 'user-1', name: 'A', memoryMode: 'project-only', createdAt: now, updatedAt: now },
      { id: 'b', userId: 'user-1', name: 'B', memoryMode: 'project-only', createdAt: now, updatedAt: now },
      { id: 'other', userId: 'user-2', name: 'Other', memoryMode: 'project-only', createdAt: now, updatedAt: now },
    ]);
    const personal = { version: 1, projectId: null, mode: 'default' } as const;
    const a = { version: 1, projectId: 'a', mode: 'project-only' } as const;
    const b = { version: 1, projectId: 'b', mode: 'project-only' } as const;
    const shared = { version: 1, projectId: 'default', mode: 'default' } as const;
    const records = await Promise.all([personal, shared, a, b].map(contextScope => dao.saveMemory({
      ...memoryInput('user-1', 'identical marker'), contextScope,
    })));
    expect(new Set(records.map(record => record.id)).size).to.equal(4);
    expect((await dao.saveMemory({ ...memoryInput('user-1', 'identical marker'), contextScope: a })).id).to.equal(records[2].id);

    await knex('memories').where({ id: records[3].id }).update({ updatedAt: Date.now() + 10000 });
    expect((await dao.getRecentMemories('user-1', 1, a)).map(row => row.id)).to.deep.equal([records[2].id]);
    expect((await dao.getCollectionSummary('user-1', personal)).recordCount).to.equal(2);
    expect((await dao.getMemoriesByUserId('user-1', shared)).map(row => row.id)).to.have.members(records.slice(0, 2).map(row => row.id));
    expect((await dao.listMemories({ userId: 'user-1', limit: 20, contextScope: a })).memories.map(row => row.id)).to.deep.equal([records[2].id]);
    expect((await dao.getMemoriesByUserId('user-1'))).to.have.length(4);
    expect(await dao.getMemoriesByUserId('user-2', a)).to.have.length(0);

    expect(await dao.deleteMemoryForUser(records[3].id, 'user-1', a)).to.equal(false);
    expect((await dao.updateMemory({ ...memoryInput('user-1', 'changed'), id: records[0].id, contextScope: a })).status).to.equal('not_found');
    await dao.clearMemoriesForUser('user-1', undefined, 'a');
    expect(await dao.getMemoriesByUserId('user-1')).to.have.length(3);
    expect(await dao.getMemoriesByUserId('user-1', a)).to.have.length(0);
  });

  it("moves owner-authorized memories without duplicating content or exposing another user's records", async () => {
    const now = new Date();
    await knex('projects').insert({ id: 'private', userId: 'user-1', name: 'Private', memoryMode: 'project-only', createdAt: now, updatedAt: now });
    const scope = { version: 1, projectId: 'private', mode: 'project-only' } as const;
    const memory = await dao.saveMemory({ ...memoryInput('user-1', 'private marker'), contextScope: scope });

    expect(await dao.moveMemory(memory.id, 'user-2', null)).to.equal(false);
    expect(await dao.moveMemory(memory.id, 'user-1', null)).to.equal(true);
    expect(await dao.getMemoriesByUserId('user-1', scope)).to.have.length(0);
    expect((await dao.getMemoriesByUserId('user-1'))[0]).to.include({ id: memory.id, content: memory.content, projectId: null });
  });

  it("normalizes SQLite dates on every memory-returning path and serializes API DTO dates as ISO strings", async () => {
    const input = memoryInput("user-1", "remember the fixture");

    const saved = await dao.saveMemory(input);
    const raw = await knex("memories").where({ id: saved.id }).first();

    expect(raw.createdAt).to.be.a("number");
    expect(raw.updatedAt).to.be.a("number");

    const duplicate = await dao.saveMemory(input);
    expect(saved.saveStatus).to.equal("created");
    expect(duplicate.saveStatus).to.equal("already_saved");
    const all = await dao.getMemoriesByUserId("user-1");
    const recent = await dao.getRecentMemories("user-1", 1);
    const page = await dao.listMemories({ userId: "user-1", limit: 1 });
    const unchanged = await dao.updateMemory({ ...input, id: saved.id });
    const updated = await dao.updateMemory({ ...memoryInput("user-1", "updated fixture"), id: saved.id });

    expect(unchanged.status).to.equal("unchanged");
    expect(updated.status).to.equal("updated");
    if (unchanged.status !== "unchanged" || updated.status !== "updated") throw new Error("Expected memory update results");

    for (const memory of [saved, duplicate, ...all, ...recent, ...page.memories, unchanged.memory, updated.memory]) {
      expect(memory.createdAt).to.be.instanceOf(Date);
      expect(memory.updatedAt).to.be.instanceOf(Date);
      expect(memory.createdAt?.getTime()).to.equal(raw.createdAt);
    }

    const payload = JSON.parse(JSON.stringify({
      memories: page.memories.map(MemoryMapper.toDto),
      total: page.total,
    }));

    expect(payload.total).to.equal(1);
    expect(payload.memories[0]).to.include({
      createdAt: new Date(raw.createdAt).toISOString(),
      updatedAt: new Date(raw.updatedAt).toISOString(),
    });
  });

  it("normalizes SQLite UTC timestamp text and epoch zero while retaining optional missing dates", async () => {
    for (const [id, timestamp] of [["epoch", 0], ["sql", "2026-01-02 03:04:05"], ["iso", "2026-01-02T03:04:05.123Z"], ["missing", null]] as const) {
      await knex("memories").insert({ ...memoryInput("user-1", id), id, createdAt: timestamp, updatedAt: timestamp });
    }

    const memories = new Map((await dao.getMemoriesByUserId("user-1")).map(memory => [memory.id, memory]));

    const expected = new Map([
      ["epoch", "1970-01-01T00:00:00.000Z"],
      ["sql", "2026-01-02T03:04:05.000Z"],
      ["iso", "2026-01-02T03:04:05.123Z"],
    ]);

    for (const [id, iso] of expected) {
      expect(memories.get(id)?.createdAt?.toISOString()).to.equal(iso);
      expect(memories.get(id)?.updatedAt?.toISOString()).to.equal(iso);
    }

    expect(memories.get("missing")).to.include({ createdAt: undefined, updatedAt: undefined });
  });

  it("preserves Date-valued PostgreSQL driver timestamps without mutating driver rows", async () => {
    const createdAt = new Date("2026-01-02T03:04:05.123Z");
    const updatedAt = new Date("2026-01-03T03:04:05.123Z");
    let driverRow: Memory | undefined;
    knex.client.config.postProcessResponse = (result: unknown) => {
      if (result && typeof result === "object" && "contentHash" in result) {
        const row = result as Record<string, unknown>;
        driverRow = {
          ...row,
          id: String(row.id),
          content: String(row.content),
          userId: String(row.userId),
          createdAt,
          updatedAt,
        };

        return driverRow;
      }

      return result;
    };

    const memory = await dao.saveMemory(memoryInput("user-1", "PostgreSQL date shape"));

    expect(memory.createdAt?.toISOString()).to.equal(createdAt.toISOString());
    expect(memory.updatedAt?.toISOString()).to.equal(updatedAt.toISOString());
    expect(driverRow?.createdAt).to.equal(createdAt);
    expect(driverRow?.updatedAt).to.equal(updatedAt);
    expect(memory).not.to.equal(driverRow);
  });

  it("returns only the requested user's memories and never falls back globally", async () => {
    await dao.saveMemory(memoryInput("user-1", "first user"));
    await dao.saveMemory(memoryInput("user-2", "second user"));

    expect(await dao.getMemoriesByUserId("missing-user")).to.deep.equal([]);
    const userMemories = await dao.getMemoriesByUserId("user-1");

    expect(userMemories.map((memory) => memory.content)).to.deep.equal(["first user"]);
  });

  it("orders memories by update, creation, and id", async () => {
    await knex("memories").insert([
      {
        id: "b",
        content: "newer-b",
        contentHash: computeMemoryContentHash("newer-b"),
        userId: "user-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "a",
        content: "newer-a",
        contentHash: computeMemoryContentHash("newer-a"),
        userId: "user-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "older",
        content: "older",
        contentHash: computeMemoryContentHash("older"),
        userId: "user-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);

    const memories = await dao.getMemoriesByUserId("user-1");

    expect(memories.map((memory) => memory.id)).to.deep.equal(["a", "b", "older"]);
  });

  it("deletes only a row owned by the supplied user", async () => {
    const memory = await dao.saveMemory(memoryInput("user-1", "private"));

    expect(await dao.deleteMemoryForUser(memory.id, "user-2")).to.equal(false);
    expect(await dao.deleteMemoryForUser(memory.id, "user-1")).to.equal(true);
    expect(await dao.getMemoriesByUserId("user-1")).to.deep.equal([]);
  });

  it("cascades memory deletion when its owning user is deleted", async () => {
    const now = new Date();
    await knex('projects').insert({ id: 'owned', userId: 'user-1', name: 'Owned', memoryMode: 'project-only', createdAt: now, updatedAt: now });
    await dao.saveMemory({ ...memoryInput("user-1", "private"), contextScope: { version: 1, projectId: 'owned', mode: 'project-only' } });

    await knex("users").where({ id: "user-1" }).del();

    expect(await dao.getMemoriesByUserId("user-1")).to.deep.equal([]);
  });

  it("returns one canonical record for concurrent exact duplicate writes", async () => {
    const input = memoryInput("user-1", "Use PowerShell");

    const [first, second] = await Promise.all([
      dao.saveMemory(input),
      dao.saveMemory(input),
    ]);

    expect(first.id).to.equal(second.id);

    expect(await dao.getCollectionSummary("user-1")).to.deep.equal({
      recordCount: 1,
      contentCharacters: "Use PowerShell".length,
    });
  });

  it("returns a deterministic bounded recent collection", async () => {
    await dao.saveMemory(memoryInput("user-1", "first"));
    await dao.saveMemory(memoryInput("user-1", "second"));

    expect(await dao.getRecentMemories("user-1", 1)).to.have.length(1);
  });

  it("lists a deterministic user-scoped page with case-insensitive filtering", async () => {
    await insertMemory(knex, "a", "user-1", "PowerShell profile", "2026-01-03T00:00:00.000Z");
    await insertMemory(knex, "b", "user-1", "PowerShell scripts", "2026-01-02T00:00:00.000Z");
    await insertMemory(knex, "c", "user-1", "Uses Windows", "2026-01-01T00:00:00.000Z");
    await insertMemory(knex, "foreign", "user-2", "PowerShell private", "2026-01-04T00:00:00.000Z");

    const firstPage = await dao.listMemories({ userId: "user-1", query: "powershell", limit: 1 });

    expect(firstPage.memories.map(memory => memory.id)).to.deep.equal(["a"]);
    expect(firstPage).to.include({ total: 2, hasMore: true });

    const secondPage = await dao.listMemories({
      userId: "user-1",
      query: "POWERSHELL",
      limit: 1,
      cursor: {
        id: "a",
        updatedAt: new Date("2026-01-03T00:00:00.000Z"),
        createdAt: new Date("2026-01-03T00:00:00.000Z"),
      },
    });

    expect(secondPage.memories.map(memory => memory.id)).to.deep.equal(["b"]);
    expect(secondPage).to.include({ total: 2, hasMore: false });
  });

  it("treats unchanged updates as idempotent and prevents cross-user updates", async () => {
    const memory = await dao.saveMemory(memoryInput("user-1", "Use PowerShell"));

    const contentHash = computeMemoryContentHash("Use PowerShell");

    expect(await dao.updateMemory({
      id: memory.id,
      userId: "user-1",
      content: "Use PowerShell",
      contentHash,
    })).to.deep.include({ status: "unchanged" });
    expect(await dao.updateMemory({
      id: memory.id,
      userId: "user-2",
      content: "Use Bash",
      contentHash: computeMemoryContentHash("Use Bash"),
    })).to.deep.equal({ status: "not_found" });
  });

  it("updates canonical content and reports duplicate collisions", async () => {
    const first = await dao.saveMemory(memoryInput("user-1", "Use PowerShell"));
    await dao.saveMemory(memoryInput("user-1", "Uses Windows"));

    const updated = await dao.updateMemory({
      id: first.id,
      userId: "user-1",
      content: "Use PowerShell 7",
      contentHash: computeMemoryContentHash("Use PowerShell 7"),
    });

    expect(updated.status).to.equal("updated");

    if (updated.status === "updated") {
      expect(updated.memory.content).to.equal("Use PowerShell 7");
    }

    expect(await dao.updateMemory({
      id: first.id,
      userId: "user-1",
      content: "Uses Windows",
      contentHash: computeMemoryContentHash("Uses Windows"),
    })).to.deep.equal({ status: "duplicate" });
  });

  it("clears only the authenticated user's memories", async () => {
    await dao.saveMemory(memoryInput("user-1", "first"));
    await dao.saveMemory(memoryInput("user-1", "second"));
    await dao.saveMemory(memoryInput("user-2", "private"));

    expect(await dao.clearMemoriesForUser("user-1")).to.equal(2);
    expect(await dao.getMemoriesByUserId("user-1")).to.deep.equal([]);
    expect(await dao.getMemoriesByUserId("user-2")).to.have.length(1);
  });
});

function memoryInput(userId: string, content: string) {
  return { userId, content, contentHash: computeMemoryContentHash(content) };
}

async function insertMemory(
  knex: Knex,
  id: string,
  userId: string,
  content: string,
  timestamp: string,
): Promise<void> {
  await knex("memories").insert({
    id,
    userId,
    content,
    contentHash: computeMemoryContentHash(content),
    createdAt: new Date(timestamp),
    updatedAt: new Date(timestamp),
  });
}
