import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { KnexAuthTokenDao } from "./KnexAuthTokenDao.js";
import { KnexTotpRecoveryCodeDao } from "./KnexTotpRecoveryCodeDao.js";

describe("Knex authentication authority DAOs", () => {
  let knex: Knex;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await createTables(knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("returns Date values for stored operation authorization timestamps throughout the token lifecycle", async () => {
    const dao = new KnexAuthTokenDao(knex);
    const tokenHash = Buffer.from("operation-request");
    const expiresAt = new Date(Date.now() + 60_000);
    const created = await dao.create({
      userId: "user-1",
      tokenHash,
      type: "cli_operation_authorization",
      expiresAt,
      usedAt: null,
      revokedAt: null,
      metadata: { tokenPurpose: "operation_request", requestedAction: "admin_allowlist_write" },
    });
    const active = await dao.findByTokenHash(tokenHash, created.type);
    const listed = await dao.findActiveByUserId("user-1", created.type);

    expect(listed).to.have.length(1);
    for (const record of [created, active!, listed[0]]) {
      expect(record.createdAt).to.be.instanceOf(Date);
      expect(record.createdAt.getTime()).to.equal(created.createdAt.getTime());
      expect(record.expiresAt.toISOString()).to.equal(expiresAt.toISOString());
      expect(record.usedAt).to.be.null;
      expect(record.revokedAt).to.be.null;
    }

    expect(await dao.markUsed(created.id)).to.equal(true);
    await dao.markRevoked(created.id);
    const consumed = await dao.findAnyByTokenHash(tokenHash, created.type);
    expect(consumed?.usedAt).to.be.instanceOf(Date);
    expect(consumed?.revokedAt).to.be.instanceOf(Date);
    expect(await dao.findByTokenHash(tokenHash, created.type)).to.be.undefined;
  });

  it("consumes an authentication challenge exactly once", async () => {
    const now = new Date();
    await knex("auth_tokens").insert({
      id: "challenge-1",
      tokenHash: Buffer.from("challenge"),
      type: "passkey_authentication",
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
    });
    const first = new KnexAuthTokenDao(knex);
    const second = new KnexAuthTokenDao(knex);

    const results = await Promise.all([
      first.markUsed("challenge-1"),
      second.markUsed("challenge-1"),
    ]);

    expect(results.filter(Boolean)).to.have.length(1);
  });

  it("consumes a TOTP recovery code exactly once", async () => {
    const now = new Date();
    await knex("totp_recovery_codes").insert({
      id: "recovery-1",
      userId: "user-1",
      codeHash: "hash",
      createdAt: now,
    });
    const first = new KnexTotpRecoveryCodeDao(knex);
    const second = new KnexTotpRecoveryCodeDao(knex);

    const results = await Promise.all([
      first.markUsed("recovery-1"),
      second.markUsed("recovery-1"),
    ]);

    expect(results.filter(Boolean)).to.have.length(1);
  });

});

async function createTables(knex: Knex): Promise<void> {
  await knex.schema.createTable("auth_tokens", table => {
    table.string("id").primary();
    table.binary("tokenHash").notNullable();
    table.string("type").notNullable();
    table.string("userId").nullable();
    table.timestamp("expiresAt").notNullable();
    table.timestamp("usedAt").nullable();
    table.timestamp("revokedAt").nullable();
    table.string("consumedIp").nullable();
    table.string("consumedUserAgent").nullable();
    table.text("metadata").nullable();
    table.timestamp("createdAt").notNullable();
  });
  await knex.schema.createTable("totp_recovery_codes", table => {
    table.string("id").primary();
    table.string("userId").notNullable();
    table.string("codeHash").notNullable();
    table.timestamp("createdAt").notNullable();
    table.timestamp("usedAt").nullable();
    table.timestamp("revokedAt").nullable();
  });
}
