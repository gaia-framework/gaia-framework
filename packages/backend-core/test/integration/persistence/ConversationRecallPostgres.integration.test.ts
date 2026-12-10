import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { KnexConversationRecallCanonicalRepository } from "../../../src/core/infrastructure/persistence/repositories/conversation-recall/KnexConversationRecallCanonicalRepository.js";

const runPostgresRecallTests = process.env.GAIA_RUN_POSTGRES_RECALL_TESTS === "true";
const describePostgres = runPostgresRecallTests ? describe : describe.skip;
const tokens = {
  count: (text: string) => text.split(/\s+/u).filter(Boolean).length,
  truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" "),
};

describePostgres("conversation recall PostgreSQL pagination", () => {
  let knex: Knex;

  before(() => {
    knex = createKnex({
      client: "pg",
      connection: {
        host: process.env.POSTGRES_DATABASE_URL ?? "localhost",
        port: Number(process.env.POSTGRES_PORT ?? 5432),
        database: process.env.POSTGRES_DATABASE_NAME ?? "gaia",
        user: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        ssl: process.env.POSTGRES_DATABASE_SSL_ENABLED === "true"
          ? { rejectUnauthorized: process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" }
          : undefined,
      },
      pool: { min: 0, max: 1 },
    });
  });

  after(async () => {
    await knex?.destroy();
  });

  it("paginates microsecond timestamps without including Fresh or worker conversations", async () => {
    await knex.transaction(async transaction => {
      await createTemporaryTables(transaction);
      await seedMicrosecondConversations(transaction);
      const repository = new KnexConversationRecallCanonicalRepository(transaction, tokens);
      const dateRange = {
        dateFrom: new Date("2026-07-15T12:00:00.000Z"),
        dateTo: new Date("2026-07-15T12:00:01.000Z"),
      };

      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await repository.getRecentConversations({
          userId: "user-1",
          defaultEnabled: true,
          limit: 1,
          cursor,
          ...dateRange,
        });
        seen.push(...page.conversations.map(conversation => conversation.conversationId));
        cursor = page.nextCursor;
      } while (cursor);

      expect(seen).to.deep.equal(["conversation-3", "conversation-2", "conversation-1"]);
    });
  });
});

async function createTemporaryTables(knex: Knex.Transaction): Promise<void> {
  await knex.raw(`
    CREATE TEMP TABLE conversations (
      id varchar PRIMARY KEY,
      title varchar NOT NULL,
      "projectId" varchar,
      purpose varchar NOT NULL DEFAULT 'chat',
      fresh boolean NOT NULL DEFAULT false,
      "createdAt" timestamptz NOT NULL,
      "lastActivityAt" timestamptz
    ) ON COMMIT DROP;
    CREATE TEMP TABLE projects (id varchar PRIMARY KEY, "userId" varchar, "memoryMode" varchar) ON COMMIT DROP;
    CREATE TEMP TABLE conversation_participants (
      "conversationId" varchar NOT NULL,
      "userId" varchar NOT NULL,
      "participantType" varchar NOT NULL
    ) ON COMMIT DROP;
    CREATE TEMP TABLE conversation_recall_preferences (
      "userId" varchar PRIMARY KEY,
      enabled boolean NOT NULL
    ) ON COMMIT DROP;
    CREATE TEMP TABLE messages (
      id varchar PRIMARY KEY,
      "conversationId" varchar NOT NULL,
      sequence bigint,
      role varchar NOT NULL,
      content jsonb NOT NULL,
      timestamp timestamptz NOT NULL
    ) ON COMMIT DROP;
  `);
}

async function seedMicrosecondConversations(knex: Knex.Transaction): Promise<void> {
  await knex.raw(`
    INSERT INTO conversations (id, title, "createdAt", "lastActivityAt") VALUES
      ('conversation-1', 'First', '2026-07-15 12:00:00+00', '2026-07-15 12:00:00.123700+00'),
      ('conversation-2', 'Second', '2026-07-15 12:00:00+00', '2026-07-15 12:00:00.123800+00'),
      ('conversation-3', 'Third', '2026-07-15 12:00:00+00', '2026-07-15 12:00:00.123900+00');
    INSERT INTO conversations (id, title, purpose, "createdAt", "lastActivityAt") VALUES
      ('worker-conversation', 'Worker', 'subagent', '2026-07-15 12:00:00+00', '2026-07-15 12:00:00.123850+00');
    INSERT INTO conversations (id, title, fresh, "createdAt", "lastActivityAt") VALUES
      ('fresh-conversation', 'Fresh', true, '2026-07-15 12:00:00+00', '2026-07-15 12:00:00.123875+00');
    INSERT INTO conversation_participants ("conversationId", "userId", "participantType") VALUES
      ('conversation-1', 'user-1', 'user'),
      ('conversation-2', 'user-1', 'user'),
      ('conversation-3', 'user-1', 'user'),
      ('worker-conversation', 'user-1', 'user'),
      ('fresh-conversation', 'user-1', 'user');
    INSERT INTO messages (id, "conversationId", sequence, role, content, timestamp) VALUES
      ('message-1', 'conversation-1', 1, 'user', '[]'::jsonb, '2026-07-15 12:00:00.123700+00'),
      ('message-2', 'conversation-2', 1, 'user', '[]'::jsonb, '2026-07-15 12:00:00.123800+00'),
      ('message-3', 'conversation-3', 1, 'user', '[]'::jsonb, '2026-07-15 12:00:00.123900+00'),
      ('worker-message', 'worker-conversation', 1, 'user', '[]'::jsonb, '2026-07-15 12:00:00.123850+00'),
      ('fresh-message', 'fresh-conversation', 1, 'user', '[]'::jsonb, '2026-07-15 12:00:00.123875+00');
  `);
}
