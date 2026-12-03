import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { up, down } from "./migrations/refresh_tokens/20260329000150_ensure_auth_session_tables.js";
import { up as createUsers } from "../../../../../user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js";
import { up as emailUp, down as emailDown } from "../../../../../user/infrastructure/persistence/db/knex/migrations/users/20260330000100_create_pending_email_reservations_table.js";

describe("Historical session and email migration compatibility", () => {
  let database: Knex;
  beforeEach(async () => {
    database = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await createUsers(database);
  });
  afterEach(async () => database.destroy());

  it("creates missing session tables, is repeatable, and does not drop them on rollback", async () => {
    await up(database);
    await up(database);
    await down(database);
    for (const table of ["auth_sessions", "auth_refresh_tokens", "oauth_authorization_codes"]) {
      expect(await database.schema.hasTable(table)).to.equal(true);
    }
  });

  it("rejects a partial schema without changing existing data", async () => {
    await database.schema.createTable("auth_sessions", table => table.string("id").primary());
    await database("auth_sessions").insert({ id: "retained" });
    let failure: unknown;
    try { await up(database); } catch (error) { failure = error; }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include("partial existing schema");
    expect(await database("auth_sessions").first()).to.deep.equal({ id: "retained" });
    expect(await database.schema.hasTable("auth_refresh_tokens")).to.equal(false);
  });

  it("preserves preexisting complete session tables during both directions", async () => {
    for (const table of ["auth_sessions", "auth_refresh_tokens", "oauth_authorization_codes"]) {
      await database.schema.createTable(table, builder => builder.string("id").primary());
      await database(table).insert({ id: "retained" });
    }
    await up(database);
    await down(database);
    expect(await database("auth_sessions").first()).to.deep.equal({ id: "retained" });
  });

  it("keeps the retired email ledger entry without creating or dropping schema", async () => {
    await emailUp(database);
    expect(await database.schema.hasTable("pending_email_reservations")).to.equal(false);
    await database.schema.createTable("pending_email_reservations", table => table.string("id").primary());
    await database("pending_email_reservations").insert({ id: "retained" });
    await emailUp(database);
    await emailDown(database);
    expect(await database("pending_email_reservations").first()).to.deep.equal({ id: "retained" });
  });
});
