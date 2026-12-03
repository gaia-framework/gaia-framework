import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import knex, { type Knex } from "knex";
import type { ContentMediaService } from "../../../domain/ports/services/media/ContentMediaService.js";
import { KnexMediaReferenceRecorder } from "../../persistence/repositories/media/KnexMediaReferenceRecorder.js";
import { ContentMediaMaintenanceService } from "./ContentMediaMaintenanceService.js";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("ContentMediaMaintenanceService", () => {
  let database: Knex;

  beforeEach(async () => {
    database = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await database.schema.createTable("conversations", table => {
      table.string("id").primary();
      table.string("userId").notNullable();
    });
    await database.schema.createTable("messages", table => {
      table.string("id").primary();
      table.string("conversationId").notNullable();
      table.json("content").notNullable();
    });
    await database.schema.createTable("media", table => {
      table.string("id").primary();
      table.string("status").notNullable();
      table.string("referenceState").notNullable();
      table.string("origin").notNullable();
      table.timestamp("listedAt").nullable();
      table.timestamp("updatedAt").notNullable();
    });
    await database.schema.createTable("media_references", table => {
      table.string("mediaId").notNullable();
      table.string("ownerType").notNullable();
      table.string("ownerId").notNullable();
      table.text("contentPath").notNullable();
      table.string("contentPathHash", 64).notNullable();
      table.unique(["mediaId", "ownerType", "ownerId", "contentPathHash"]);
    });
    await database.schema.createTable("runs", table => {
      table.string("id").primary();
      table.string("userId").notNullable();
      table.string("conversationId").notNullable();
    });
    await createRunRecordTable("run_execution_snapshots", "runId", ["payload"]);
    await createRunRecordTable("run_events", "id", ["payload"]);
    await createRunRecordTable("run_approval_checkpoints", "id", ["continuationDelta", "toolCalls"]);
    await createRunRecordTable("run_approval_requests", "id", ["gatedToolCalls", "metadata"]);
    await createRunRecordTable("tool_invocations", "id", ["displayArguments", "displayResult"]);
  });

  afterEach(async () => database.destroy());

  it("reports counts without changing payloads in audit mode", async () => {
    await seedInlineMessage();
    const service = createMaintenanceService();

    const result = await service.run("audit");

    expect(result.totals).to.deep.equal({ scanned: 1, noncompliant: 1, remediated: 0 });
    const row = await database("messages").where({ id: "message-1" }).first();
    expect(JSON.parse(row.content)[0].type).to.equal("image");
  });

  it("replaces recognized inline media during explicit remediation", async () => {
    await seedInlineMessage();
    const service = createMaintenanceService();

    const result = await service.run("remediate");

    expect(result.totals).to.deep.equal({ scanned: 1, noncompliant: 1, remediated: 1 });
    const row = await database("messages").where({ id: "message-1" }).first();
    expect(JSON.parse(row.content)).to.deep.equal([{ type: "image", mediaId: "media-1" }]);
    const reference = await database("media_references").where({ mediaId: "media-1" }).first();
    expect(reference).to.include({ ownerType: "message", ownerId: "message-1" });
  });

  it("rolls back canonical JSON when reference synchronization fails", async () => {
    await seedInlineMessage();
    await database("media").where({ id: "media-1" }).del();

    await expect(createMaintenanceService().run("remediate")).to.be.rejectedWith(
      "unavailable media",
    );

    const row = await database("messages").where({ id: "message-1" }).first();
    expect(JSON.parse(row.content)).to.deep.equal([
      { type: "image", url: "data:image/png;base64,aGVsbG8=" },
    ]);
    expect(await database("media_references")).to.be.empty;
  });

  async function createRunRecordTable(tableName: string, idColumn: string, jsonColumns: string[]) {
    await database.schema.createTable(tableName, table => {
      table.string(idColumn).primary();
      if (idColumn !== "runId") table.string("runId").notNullable();
      jsonColumns.forEach(column => table.json(column).nullable());
    });
  }

  async function seedInlineMessage() {
    await database("media").insert({
      id: "media-1",
      status: "ready",
      referenceState: "pending_reference",
      origin: "conversation_attachment",
      listedAt: new Date(),
      updatedAt: new Date(),
    });
    await database("conversations").insert({ id: "conversation-1", userId: "user-1" });
    await database("messages").insert({
      id: "message-1",
      conversationId: "conversation-1",
      content: JSON.stringify([{ type: "image", url: "data:image/png;base64,aGVsbG8=" }]),
    });
  }

  function createMaintenanceService(): ContentMediaMaintenanceService {
    return new ContentMediaMaintenanceService(
      database,
      createMediaService(),
      new KnexMediaReferenceRecorder(),
    );
  }
});

function createMediaService(): ContentMediaService {
  const transform = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(transform);
    if (!value || typeof value !== "object") return value;
    const candidate = value as Record<string, unknown>;
    if (candidate.type === "image" && "url" in candidate) {
      return { type: "image", mediaId: "media-1" };
    }
    return Object.fromEntries(Object.entries(candidate).map(([key, entry]) => [key, transform(entry)]));
  };
  const assertDurable = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(assertDurable);
    if (!value || typeof value !== "object") return;
    const candidate = value as Record<string, unknown>;
    if (candidate.type === "image") throw new Error("inline media");
    Object.values(candidate).forEach(assertDurable);
  };
  return {
    storeContentMedia: async content => transform(content) as never,
    storeBinaryMedia: async () => { throw new Error("not used"); },
    resolveContentMedia: async content => content as never,
    storeStructuredMedia: async value => transform(value),
    resolveStructuredMedia: async value => value,
    storeDisplayMedia: async display => display,
    resolveDisplayMedia: async display => display,
    assertDurableContent: assertDurable,
    assertDurableStructuredMedia: assertDurable,
  };
}
