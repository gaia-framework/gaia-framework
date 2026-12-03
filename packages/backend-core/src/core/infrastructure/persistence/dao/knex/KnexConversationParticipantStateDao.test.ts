import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import type { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { KnexConversationParticipantStateDao } from "./KnexConversationParticipantStateDao.js";

describe("KnexConversationParticipantStateDao", () => {
  let knex: Knex;
  let dao: KnexConversationParticipantStateDao;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.schema.createTable("messages", table => {
      table.string("id").primary();
      table.string("conversationId").notNullable();
      table.integer("sequence").notNullable();
    });
    await knex.schema.createTable("conversation_participant_state", table => {
      table.string("conversationId").notNullable();
      table.string("userId").notNullable();
      table.integer("summaryVersion").notNullable().defaultTo(0);
      table.integer("lastReadMessageSequence").nullable();
      table.timestamp("lastReadAt").nullable();
      table.timestamp("createdAt").notNullable();
      table.timestamp("updatedAt").notNullable();
      table.primary(["conversationId", "userId"]);
    });
    dao = new KnexConversationParticipantStateDao(logger, knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("never regresses a cursor or timestamp under concurrent updates", async () => {
    const older = new Date("2026-08-01T12:00:00.000Z");
    const newer = new Date("2026-08-01T12:01:00.000Z");
    await Promise.all([
      dao.advanceReadCursor("conversation-1", "user-1", 10, older),
      dao.advanceReadCursor("conversation-1", "user-1", 5, newer),
    ]);

    const state = await dao.getState("conversation-1", "user-1");
    expect(Number(state?.lastReadMessageSequence)).to.equal(10);
    expect(new Date(state?.lastReadAt as Date).getTime()).to.equal(newer.getTime());
  });

  it("increments summary version only when the persisted read sequence advances", async () => {
    await knex("messages").insert([
      { id: "message-1", conversationId: "conversation-1", sequence: 1 },
      { id: "message-2", conversationId: "conversation-1", sequence: 2 },
    ]);
    const now = new Date();
    const first = await dao.markConversationRead("conversation-1", "user-1", 2, now);
    const second = await dao.markConversationRead("conversation-1", "user-1", 1, new Date(now.getTime() + 1_000));

    expect(first.didAdvance).to.equal(true);
    expect(second.didAdvance).to.equal(false);
    expect(Number(second.state?.summaryVersion)).to.equal(1);
    expect(Number(second.state?.lastReadMessageSequence)).to.equal(2);
  });
});

const logger: LoggerService = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};
