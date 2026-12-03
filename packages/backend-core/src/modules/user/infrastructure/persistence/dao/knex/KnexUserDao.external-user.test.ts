import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import knex, { type Knex } from "knex";
import {
  down as downUsers,
  up as upUsers,
} from "../../db/knex/migrations/users/20250623001214_create_users_table.js";
import {
  down as downUserStateVersion,
  up as upUserStateVersion,
} from "../../db/knex/migrations/users/20260801000200_add_user_state_version.js";
import {
  down as downUserIdentities,
  up as upUserIdentities,
} from "../../db/knex/migrations/user_identities/20260329000100_create_user_identities_table.js";
import { KnexUserDao } from "./KnexUserDao.js";
import { User } from "../../../../domain/models/User.js";
import { UserIdentity } from "../../../../domain/models/UserIdentity.js";
import type { OwnerSignInCapabilities } from "../../../../domain/models/OwnerBootstrap.js";

chai.use(chaiAsPromised);

describe("KnexUserDao external-user resolution", () => {
  const capabilities: OwnerSignInCapabilities = {
    email: true,
    msentra: true,
    apple: true,
    google: true,
    passkey: { enabled: true, allowedAaguids: null },
  };
  let databasePath: string;
  let firstConnection: Knex;
  let secondConnection: Knex;

  beforeEach(async () => {
    databasePath = join(
      tmpdir(),
      `gaia-external-user-${randomUUID()}.sqlite`,
    );
    firstConnection = createConnection(databasePath);
    secondConnection = createConnection(databasePath);
    await firstConnection.raw("PRAGMA journal_mode = WAL");
    await firstConnection.raw("PRAGMA busy_timeout = 5000");
    await secondConnection.raw("PRAGMA busy_timeout = 5000");
    await upUsers(firstConnection);
    await upUserStateVersion(firstConnection);
    await upUserIdentities(firstConnection);
  });

  afterEach(async () => {
    await downUserIdentities(firstConnection);
    await downUserStateVersion(firstConnection);
    await downUsers(firstConnection);
    await Promise.all([
      firstConnection.destroy(),
      secondConnection.destroy(),
    ]);
    await rm(databasePath, { force: true });
    await rm(`${databasePath}-shm`, { force: true });
    await rm(`${databasePath}-wal`, { force: true });
  });

  it("commits one user and identity across competing database connections", async () => {
    const firstDao = new KnexUserDao(firstConnection, capabilities);
    const secondDao = new KnexUserDao(secondConnection, capabilities);

    const [first, second] = await Promise.all([
      firstDao.resolveExternalUser("discord", "provider-user-1", "First"),
      secondDao.resolveExternalUser("discord", "provider-user-1", "Second"),
    ]);

    expect(first.id).to.equal(second.id);
    expect(Number((await firstConnection("users")
      .count<{ count: number }[]>("id as count"))[0]?.count)).to.equal(1);
    expect(Number((await firstConnection("user_identities")
      .count<{ count: number }[]>("id as count"))[0]?.count)).to.equal(1);
  });

  it("atomically creates one first-party user and identity across competing connections", async () => {
    const firstDao = new KnexUserDao(firstConnection, capabilities);
    const secondDao = new KnexUserDao(secondConnection, capabilities);
    const firstUser = createFirstPartyUser("first-user");
    const secondUser = createFirstPartyUser("second-user");

    const [first, second] = await Promise.all([
      firstDao.registerFirstPartyUser(firstUser, createIdentity(firstUser.id, "first-identity")),
      secondDao.registerFirstPartyUser(secondUser, createIdentity(secondUser.id, "second-identity")),
    ]);

    expect(new Set([first.status, second.status])).to.deep.equal(
      new Set(["created", "existing_identity"]),
    );
    expect(Number((await firstConnection("users")
      .count<{ count: number }[]>("id as count"))[0]?.count)).to.equal(1);
    expect(Number((await firstConnection("user_identities")
      .count<{ count: number }[]>("id as count"))[0]?.count)).to.equal(1);
  });

  it("rejects a stale full-user overwrite", async () => {
    const dao = new KnexUserDao(firstConnection, capabilities);
    const user = createFirstPartyUser("versioned-user");
    await dao.save(user);
    const firstCopy = await dao.findByUserId(user.id);
    const staleCopy = await new KnexUserDao(secondConnection, capabilities).findByUserId(user.id);
    if (!firstCopy || !staleCopy) throw new Error("Expected user copies");

    firstCopy.name = "Winning update";
    firstCopy.updatedAt = new Date();
    await dao.save(firstCopy);
    staleCopy.name = "Stale update";
    staleCopy.updatedAt = new Date();

    await expect(new KnexUserDao(secondConnection, capabilities).save(staleCopy))
      .to.be.rejectedWith("User changed concurrently");
    expect((await dao.findByUserId(user.id))?.name).to.equal("Winning update");
  });

  it("atomically attaches email sign-in while advancing the user version", async () => {
    const dao = new KnexUserDao(firstConnection, capabilities);
    const user = createFirstPartyUser("federated-user");
    user.email = undefined;
    await dao.save(user);
    const persisted = await dao.findByUserId(user.id);
    if (!persisted) throw new Error("Expected persisted user");
    const identity = createEmailIdentity(user.id, "email-identity");

    const result = await dao.addEmailSignInMethod(persisted, identity);

    expect(result.status).to.equal("created");
    expect((await dao.findByUserId(user.id))?.stateVersion).to.equal(1);
    expect((await dao.findByUserId(user.id))?.email).to.equal("local@example.com");
    expect(await firstConnection("user_identities").where({ id: identity.id }).first()).to.not.be.undefined;
  });

  it("does not attach an email identity after the user version changes", async () => {
    const firstDao = new KnexUserDao(firstConnection, capabilities);
    const secondDao = new KnexUserDao(secondConnection, capabilities);
    const user = createFirstPartyUser("stale-email-user");
    user.email = undefined;
    await firstDao.save(user);
    const winner = await firstDao.findByUserId(user.id);
    const stale = await secondDao.findByUserId(user.id);
    if (!winner || !stale) throw new Error("Expected user copies");
    winner.name = "Updated elsewhere";
    winner.updatedAt = new Date();
    await firstDao.save(winner);

    const result = await secondDao.addEmailSignInMethod(
      stale,
      createEmailIdentity(user.id, "stale-email-identity"),
    );

    expect(result.status).to.equal("user_changed");
    expect(await firstConnection("user_identities").where({ userId: user.id, provider: "email" }).first()).to.be.undefined;
  });

  it("returns only active Bot Service user IDs", async () => {
    const dao = new KnexUserDao(firstConnection, capabilities);
    const activeBot = createFirstPartyUser("active-bot");
    activeBot.email = "active-bot@example.com";
    activeBot.type = "service";
    activeBot.servicePurpose = "bot";
    const inactiveBot = createFirstPartyUser("inactive-bot");
    inactiveBot.email = "inactive-bot@example.com";
    inactiveBot.type = "service";
    inactiveBot.servicePurpose = "bot";
    inactiveBot.status = "pending_deletion";
    const generalService = createFirstPartyUser("general-service");
    generalService.email = "general-service@example.com";
    generalService.type = "service";
    generalService.servicePurpose = "general";
    await Promise.all([
      dao.save(activeBot),
      dao.save(inactiveBot),
      dao.save(generalService),
    ]);

    expect(await dao.getActiveBotServiceUserIds()).to.deep.equal(["active-bot"]);
  });

  function createFirstPartyUser(id: string): User {
    const now = new Date();
    return {
      id,
      email: "first-party@example.com",
      name: "First Party",
      status: "active",
      createdAt: now,
      updatedAt: now,
      role: "user",
      type: "user",
    };
  }

  function createIdentity(userId: string, id: string): UserIdentity {
    const now = new Date();
    return {
      id,
      userId,
      provider: "msentra",
      providerNamespace: 'entra-org:11111111-1111-1111-1111-111111111111',
      providerUserId: "provider-user-1",
      providerUsername: "First Party",
      providerDisplayName: "First Party",
      email: "first-party@example.com",
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    };
  }

  function createEmailIdentity(userId: string, id: string): UserIdentity {
    const now = new Date();
    return {
      id,
      userId,
      provider: "email",
      providerNamespace: 'global',
      providerUserId: "local@example.com",
      email: "local@example.com",
      passwordHash: "password-hash",
      createdAt: now,
      updatedAt: now,
    };
  }

  function createConnection(filename: string): Knex {
    return knex({
      client: "better-sqlite3",
      connection: { filename },
      useNullAsDefault: true,
      pool: { min: 1, max: 1 },
    });
  }
});
