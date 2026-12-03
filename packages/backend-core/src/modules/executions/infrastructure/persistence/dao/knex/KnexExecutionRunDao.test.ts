import { expect } from "chai";
import knex, { type Knex } from "knex";
import {
  down as downExecutionRuns,
  up as upExecutionRuns,
} from "../../db/knex/migrations/execution_runs/20260221023111_create_execution_runs_table.js";
import {
  down as downIdempotencyKey,
  up as upIdempotencyKey,
} from "../../db/knex/migrations/execution_runs/20260728000100_add_execution_run_idempotency_key.js";
import { KnexExecutionRunDao } from "./KnexExecutionRunDao.js";

describe("KnexExecutionRunDao", () => {
  let knexClient: Knex;
  let dao: KnexExecutionRunDao;

  beforeEach(async () => {
    knexClient = knex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await upExecutionRuns(knexClient);
    await upIdempotencyKey(knexClient);
    dao = new KnexExecutionRunDao(knexClient);
  });

  afterEach(async () => {
    await downIdempotencyKey(knexClient);
    await downExecutionRuns(knexClient);
    await knexClient.destroy();
  });

  it("creates one execution for concurrent uses of an idempotency key", async () => {
    const now = new Date("2026-07-28T12:00:00.000Z");
    const create = (id: string) => dao.createOrGetRun({
      id,
      idempotencyKey: "webhook-delivery:delivery-1",
      type: "webhook.process",
      status: "queued",
      triggerKind: "webhook_delivery",
      triggerId: "00000000-0000-4000-8000-000000000010",
      queueProvider: "memory",
      queueName: "webhook-jobs",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    });

    const [first, second] = await Promise.all([
      create("00000000-0000-4000-8000-000000000001"),
      create("00000000-0000-4000-8000-000000000002"),
    ]);

    expect([first.created, second.created].sort()).to.deep.equal([
      false,
      true,
    ]);
    expect(first.run.id).to.equal(second.run.id);
    expect(await knexClient("execution_runs").count<{ count: number }[]>(
      "id as count",
    )).to.deep.equal([{ count: 1 }]);
  });

  it("allows only one worker to claim the same queued execution attempt", async () => {
    const createdAt = new Date("2026-07-28T12:00:00.000Z");
    await dao.createRun({
      id: "00000000-0000-4000-8000-000000000001",
      type: "webhook.process",
      status: "queued",
      attempts: 0,
      createdAt,
      updatedAt: createdAt,
    });

    const claims = await Promise.all([
      dao.claimRunProcessing(
        "00000000-0000-4000-8000-000000000001",
        1,
        createdAt,
      ),
      dao.claimRunProcessing(
        "00000000-0000-4000-8000-000000000001",
        1,
        createdAt,
      ),
    ]);

    expect(claims.sort()).to.deep.equal([false, true]);
  });

  it("allows a restarted BullMQ attempt to reclaim a stalled execution", async () => {
    const createdAt = new Date("2026-07-28T12:00:00.000Z");
    await dao.createRun({
      id: "00000000-0000-4000-8000-000000000001",
      type: "webhook.process",
      status: "running",
      attempts: 1,
      createdAt,
      updatedAt: createdAt,
      startedAt: createdAt,
    });

    expect(await dao.claimRunProcessing(
      "00000000-0000-4000-8000-000000000001",
      2,
      new Date("2026-07-28T12:01:00.000Z"),
    )).to.equal(true);

    const run = await dao.getRunById(
      "00000000-0000-4000-8000-000000000001",
    );
    expect(run?.status).to.equal("running");
    expect(run?.attempts).to.equal(2);
  });
});
