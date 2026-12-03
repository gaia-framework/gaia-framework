import { expect } from "chai";
import knex, { type Knex } from "knex";
import type { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { up as createTasks, down as dropTasks } from "../../db/knex/migrations/scheduled_tasks/20260325000100_create_scheduled_task_tables.js";
import { up as addVersions, down as dropVersions } from "../../db/knex/migrations/scheduled_tasks/20260802000200_add_task_versions.js";
import { KnexTaskDefinitionDao } from "./KnexTaskDefinitionDao.js";
import { KnexTaskExecutionDao } from "./KnexTaskExecutionDao.js";

describe("scheduled task optimistic authority", () => {
  let database: Knex;
  let definitions: KnexTaskDefinitionDao;
  let executions: KnexTaskExecutionDao;

  beforeEach(async () => {
    database = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await createTasks(database);
    await addVersions(database);
    const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as LoggerService;
    definitions = new KnexTaskDefinitionDao(logger, database);
    executions = new KnexTaskExecutionDao(logger, database);
  });

  afterEach(async () => {
    await dropVersions(database);
    await dropTasks(database);
    await database.destroy();
  });

  it("does not let a stale worker overwrite a concurrent pause", async () => {
    const now = new Date("2026-08-02T12:00:00.000Z");
    await definitions.save({
      id: "task-1",
      userId: "user-1",
      triggerType: "schedule",
      executionMode: "message",
      status: "active",
      conversationRoutingPolicy: "dedicated_conversation",
      deliveryChannels: ["conversation"],
      schedule: { dueAt: now, timezone: "UTC" },
      payload: { kind: "message", content: [{ type: "text", text: "test" }] },
      nextTriggerAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const stale = await definitions.getById("task-1");
    await definitions.pause("task-1", new Date(now.getTime() + 1));
    stale!.status = "completed";

    const conflict = await definitions.update(stale!).catch(error => error as Error);
    expect(conflict).to.be.instanceOf(Error);
    expect((conflict as Error).message).to.equal("scheduled_task_definition_authority_conflict");
    expect((await definitions.getById("task-1"))?.status).to.equal("paused");
  });

  it("allows only one terminal execution transition", async () => {
    const now = new Date("2026-08-02T12:00:00.000Z");
    await definitions.save({
      id: "task-1", userId: "user-1", triggerType: "schedule", executionMode: "message", status: "active",
      conversationRoutingPolicy: "dedicated_conversation", deliveryChannels: ["conversation"],
      schedule: { dueAt: now, timezone: "UTC" }, payload: { kind: "message", content: [{ type: "text", text: "test" }] },
      nextTriggerAt: now, createdAt: now, updatedAt: now,
    });
    await executions.create({
      id: "execution-1", taskDefinitionId: "task-1", userId: "user-1", executionMode: "message",
      status: "running", scheduledFor: now, startedAt: now, createdAt: now, updatedAt: now,
      deliveryChannels: ["conversation"],
    });
    const winner = await executions.getById("execution-1");
    const stale = await executions.getById("execution-1");
    winner!.status = "completed";
    winner!.completedAt = now;
    await executions.update(winner!);
    stale!.status = "failed";
    stale!.completedAt = now;

    const conflict = await executions.update(stale!).catch(error => error as Error);
    expect(conflict).to.be.instanceOf(Error);
    expect((conflict as Error).message).to.equal("scheduled_task_execution_authority_conflict");
    expect((await executions.getById("execution-1"))?.status).to.equal("completed");
  });
});
