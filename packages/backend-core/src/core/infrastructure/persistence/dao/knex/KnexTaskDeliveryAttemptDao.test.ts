import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import type { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import type { TaskDeliveryAttempt } from "../../../../domain/models/tasks/TaskDeliveryAttempt.js";
import { KnexTaskDeliveryAttemptDao } from "./KnexTaskDeliveryAttemptDao.js";

describe("KnexTaskDeliveryAttemptDao", () => {
  let knex: Knex;
  let dao: KnexTaskDeliveryAttemptDao;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.schema.createTable("task_delivery_attempts", table => {
      table.string("id").primary();
      table.string("taskExecutionId").notNullable();
      table.string("channel").notNullable();
      table.string("status").notNullable();
      table.timestamp("attemptedAt").notNullable();
      table.timestamp("completedAt").nullable();
      table.text("errorMessage").nullable();
      table.string("leaseToken").nullable();
      table.timestamp("leaseExpiresAt").nullable();
      table.integer("attemptCount").notNullable().defaultTo(0);
      table.timestamp("nextAttemptAt").nullable();
      table.string("lastErrorCode").nullable();
      table.timestamp("createdAt").notNullable();
      table.timestamp("updatedAt").notNullable();
      table.unique(["taskExecutionId", "channel"]);
    });
    dao = new KnexTaskDeliveryAttemptDao(logger, knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("terminalizes an expired email delivery claim instead of replaying it", async () => {
    const attemptedAt = new Date("2026-08-01T12:00:00.000Z");
    const attempt = createAttempt("email", attemptedAt);
    expect(await dao.claim(attempt, "lease-1", attemptedAt, new Date(attemptedAt.getTime() + 1_000))).to.not.be.null;
    expect(await dao.beginDelivery(attempt.id, "lease-1", new Date(attemptedAt.getTime() + 500))).to.equal(true);

    const replay = await dao.claim(
      attempt,
      "lease-2",
      new Date(attemptedAt.getTime() + 2_000),
      new Date(attemptedAt.getTime() + 3_000),
    );

    expect(replay).to.be.null;
    const persisted = await dao.getByExecutionAndChannel(attempt.taskExecutionId, "email");
    expect(persisted?.status).to.equal("outcome_unknown");
    expect(persisted?.lastErrorCode).to.equal("lease_expired_after_delivery_started");
    expect(persisted?.attemptCount).to.equal(1);
  });

  it("reclaims an expired email claim when delivery never started", async () => {
    const attemptedAt = new Date("2026-08-01T12:00:00.000Z");
    const attempt = createAttempt("email", attemptedAt);
    expect(await dao.claim(attempt, "lease-1", attemptedAt, new Date(attemptedAt.getTime() + 1_000))).to.not.be.null;

    const replay = await dao.claim(
      attempt,
      "lease-2",
      new Date(attemptedAt.getTime() + 2_000),
      new Date(attemptedAt.getTime() + 3_000),
    );

    expect(replay?.status).to.equal("claimed");
    expect(replay?.leaseToken).to.equal("lease-2");
    expect(replay?.attemptCount).to.equal(2);
  });

  it("reclaims an expired acknowledged delivery channel", async () => {
    const attemptedAt = new Date("2026-08-01T12:00:00.000Z");
    const attempt = createAttempt("websocket", attemptedAt);
    expect(await dao.claim(attempt, "lease-1", attemptedAt, new Date(attemptedAt.getTime() + 1_000))).to.not.be.null;

    const replay = await dao.claim(
      attempt,
      "lease-2",
      new Date(attemptedAt.getTime() + 2_000),
      new Date(attemptedAt.getTime() + 3_000),
    );

    expect(replay?.leaseToken).to.equal("lease-2");
    expect(replay?.attemptCount).to.equal(2);
  });

  it("keeps retryable attempts nonterminal while recording their next attempt", async () => {
    const attemptedAt = new Date("2026-08-01T12:00:00.000Z");
    const nextAttemptAt = new Date(attemptedAt.getTime() + 30_000);
    const attempt = createAttempt("websocket", attemptedAt);
    const claimed = await dao.claim(
      attempt,
      "lease-1",
      attemptedAt,
      new Date(attemptedAt.getTime() + 60_000),
    );

    expect(claimed).to.not.be.null;
    expect(await dao.beginDelivery(attempt.id, "lease-1", attemptedAt)).to.equal(true);
    expect(await dao.complete(
      attempt.id,
      "lease-1",
      "pending",
      attemptedAt,
      "Scheduled delivery was not sent",
      "delivery_not_sent",
      nextAttemptAt,
    )).to.equal(true);

    const persisted = await dao.getByExecutionAndChannel(attempt.taskExecutionId, "websocket");
    expect(persisted?.status).to.equal("pending");
    expect(persisted?.completedAt).to.be.undefined;
    expect(persisted?.nextAttemptAt?.toISOString()).to.equal(nextAttemptAt.toISOString());
  });
});

const logger: LoggerService = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

function createAttempt(channel: "email" | "websocket", now: Date): TaskDeliveryAttempt {
  return {
    id: `attempt-${channel}`,
    taskExecutionId: "execution-1",
    channel,
    status: "pending",
    attemptedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}
