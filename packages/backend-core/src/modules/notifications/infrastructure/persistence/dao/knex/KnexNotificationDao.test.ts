import { expect } from "chai";
import { rejects } from "node:assert/strict";
import createKnex, { type Knex } from "knex";
import { up as addCreationDelivery } from "../../db/knex/migrations/notifications/20261206000200_notification_creation_delivery.js";
import { KnexNotificationDao } from "./KnexNotificationDao.js";

describe("KnexNotificationDao", () => {
  let knex: Knex;
  let dao: KnexNotificationDao;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.schema.createTable("notifications", table => {
      table.string("id").primary();
      table.string("userId").notNullable();
      table.string("type").notNullable();
      table.string("title").notNullable();
      table.string("preview").notNullable();
      table.text("body").nullable();
      table.boolean("read").notNullable();
      table.boolean("archived").notNullable();
      table.string("priority").notNullable();
      table.text("action").nullable();
      table.string("sourceType").nullable();
      table.string("sourceId").nullable();
      table.text("metadata").nullable();
      table.timestamp("createdAt").notNullable();
      table.timestamp("updatedAt").notNullable();
      table.timestamp("readAt").nullable();
      table.timestamp("archivedAt").nullable();
    });
    await addCreationDelivery(knex);
    dao = new KnexNotificationDao(knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("admits one watcher notification across replays and isolates owner identities", async () => {
    const input = { userId: "owner", type: "watcher.match", title: "Weather", preview: "49°F", sourceType: "watcher", sourceId: "watcher-1" };
    const attempts = await Promise.all([dao.createOrGet("receipt", input), dao.createOrGet("receipt", input)]);

    expect(attempts.map(result => result.pending)).to.deep.equal(["event", "event"]);
    expect(await dao.advanceCreationDelivery("other", "receipt", "event", "push")).to.equal(false);
    expect(await dao.advanceCreationDelivery("owner", "receipt", "event", "push")).to.equal(true);
    expect((await dao.createOrGet("receipt", input)).pending).to.equal("push");
    expect(await dao.advanceCreationDelivery("owner", "receipt", "push", null)).to.equal(true);
    expect((await dao.createOrGet("receipt", input)).pending).to.equal(null);
    expect((await dao.listForUser("owner")).map(item => item.id)).to.deep.equal(["receipt"]);
    await rejects(dao.createOrGet("receipt", { ...input, userId: "other" }), /identity conflict/);
  });

  it("allows only one worker to consume a pending Insights push receipt", async () => {
    const input = { userId: "owner", type: "insight.available", title: "GAIA Insights", preview: "Update" };
    await dao.createOrGet("receipt", input);
    await dao.advanceCreationDelivery("owner", "receipt", "event", "push");

    const consume = () => dao.advanceCreationDelivery("owner", "receipt", "push", null);
    const claims = await Promise.all([consume(), consume()]);
    expect(claims.filter(Boolean)).to.have.length(1);
    expect((await dao.createOrGet("receipt", input)).pending).to.equal(null);
    expect(await dao.listForUser("owner")).to.have.length(1);
  });

  it("preserves independent read and archive updates", async () => {
    const notification = await dao.create({
      userId: "user-1",
      type: "test",
      title: "Title",
      preview: "Preview",
    });

    await Promise.all([
      dao.setReadState("user-1", notification.id, true),
      dao.setArchivedState("user-1", notification.id, true),
    ]);

    const persisted = await dao.getByIdForUser("user-1", notification.id);
    expect(persisted?.read).to.equal(true);
    expect(persisted?.archived).to.equal(true);
    expect(persisted?.readAt).to.be.instanceOf(Date);
    expect(persisted?.archivedAt).to.be.instanceOf(Date);
  });

  it("does not overwrite state flags when updating notification content", async () => {
    const notification = await dao.create({
      userId: "user-1",
      type: "test",
      title: "Title",
      preview: "Preview",
    });
    await dao.setReadState("user-1", notification.id, true);

    const updated = await dao.update("user-1", notification.id, {
      title: "Updated",
      metadata: { source: "test" },
    });

    expect(updated?.title).to.equal("Updated");
    expect(updated?.metadata).to.deep.equal({ source: "test" });
    expect(updated?.read).to.equal(true);
    expect(updated?.readAt).to.be.instanceOf(Date);
  });
});
