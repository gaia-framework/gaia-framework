import { expect } from "chai";
import createKnex, { Knex } from "knex";
import { up } from "../../db/knex/migrations/memories/20250623010539_create_memories_table.js";

interface SqliteTableColumn {
  name: string;
  notnull: number;
  type: string;
}

interface SqliteForeignKey {
  from: string;
  on_delete: string;
  table: string;
  to: string;
}

interface SqliteIndexColumn {
  desc: number;
  key: number;
  name: string;
}

async function expectDatabaseRejection(operation: Promise<unknown>): Promise<void> {
  let rejected = false;

  try {
    await operation;
  } catch {
    rejected = true;
  }

  expect(rejected).to.equal(true);
}

describe("create memories table migration", () => {
  let knex: Knex;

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
    await up(knex);
  });

  afterEach(async () => knex.destroy());

  it("requires a string owner and enforces its cascading user foreign key", async () => {
    const columns = await knex.raw("PRAGMA table_info('memories')") as SqliteTableColumn[];
    const userId = columns.find((column) => column.name === "userId");
    expect(userId).to.include({ notnull: 1, type: "varchar(255)" });

    const foreignKeys = await knex.raw("PRAGMA foreign_key_list('memories')") as SqliteForeignKey[];
    const userForeignKey = foreignKeys.find((foreignKey) => foreignKey.from === "userId");
    expect(userForeignKey).to.include({
      from: "userId",
      on_delete: "CASCADE",
      table: "users",
      to: "id",
    });

    await expectDatabaseRejection(
      knex("memories").insert({
        id: "missing-owner",
        content: "invalid",
        contentHash: "0".repeat(64),
      }),
    );
    await expectDatabaseRejection(knex("memories").insert({
      id: "unknown-owner",
      content: "invalid",
      contentHash: "a".repeat(64),
      userId: "missing-user",
    }));

    await knex("users").insert({ id: "user-1" });
    await knex("memories").insert({
      id: "owned",
      content: "valid",
      contentHash: "b".repeat(64),
      userId: "user-1",
    });
    await knex("users").where({ id: "user-1" }).del();
    expect(await knex("memories").where({ id: "owned" }).first()).to.be.undefined;
  });

  it("creates the exact user-scoped recency index", async () => {
    const indexColumns = await knex.raw(
      "PRAGMA index_xinfo('memories_user_recency_idx')",
    ) as SqliteIndexColumn[];

    expect(indexColumns.filter((column) => column.key === 1).map((column) => ({
      desc: column.desc,
      name: column.name,
    }))).to.deep.equal([
      { desc: 0, name: "userId" },
      { desc: 1, name: "updatedAt" },
      { desc: 1, name: "createdAt" },
      { desc: 0, name: "id" },
    ]);
  });

  it("prevents normalized duplicate hashes per user without crossing owners", async () => {
    await knex("users").insert([{ id: "user-1" }, { id: "user-2" }]);
    const hash = "c".repeat(64);
    await knex("memories").insert({ id: "one", userId: "user-1", content: "one", contentHash: hash });

    await expectDatabaseRejection(
      knex("memories").insert({ id: "duplicate", userId: "user-1", content: "same", contentHash: hash }),
    );
    await knex("memories").insert({ id: "other-user", userId: "user-2", content: "same", contentHash: hash });

    expect(await knex("memories").count({ count: "*" }).first()).to.deep.include({ count: 2 });
  });
});
