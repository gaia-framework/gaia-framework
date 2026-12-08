import "reflect-metadata";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ConfigService } from "@gaia-framework/config";
import { Container } from "inversify";
import knex from "knex";
import sinon from "sinon";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { InMemoryScheduledTaskWakeupScheduler } from "../../../../core/infrastructure/services/tasks/InMemoryScheduledTaskWakeupScheduler.js";
import { BullMQScheduledTaskWakeupScheduler } from "../../../../core/infrastructure/services/tasks/BullMQScheduledTaskWakeupScheduler.js";
import { WatcherService } from "../../application/WatcherService.js";
import { up } from "../persistence/db/knex/migrations/watchers/20261206000100_create_watchers.js";
import { up as addMatchFacts } from "../persistence/db/knex/migrations/watchers/20261206000200_create_watcher_match_facts.js";
import { KnexWatcherRepository } from "../persistence/KnexWatcherRepository.js";
import { WatcherWakeups } from "./WatcherWakeups.js";
import { startWatcherWorkerHost } from "./startWatcherWorkerHost.js";

const modes = ["inline", ...(process.env.GAIA_WATCHERS_TEST_REDIS_URL ? ["dedicated-worker" as const] : [])] as const;

for (const mode of modes) describe("Watcher " + mode + " host", () => {
  it("recovers a persisted timer on startup and delivers one match before its 60-second sweep", async function () {
    this.timeout(15_000);
    const db = knex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    const config = sinon.createStubInstance(ConfigService);
    const dedicated = mode === "dedicated-worker";
    const redisUrl = process.env.GAIA_WATCHERS_TEST_REDIS_URL ?? "redis://127.0.0.1:6379";
    const queueName = "watcher-host-test-" + randomUUID();
    config.getOptionalString.withArgs("queues.defaultProvider").returns(dedicated ? "bullmq" : "memory");
    config.getOptionalString.withArgs("scheduledTasks.bullmq.queueName").returns(queueName);
    config.getOptionalNumber.withArgs("watchers.pollIntervalMs").returns(60_000);
    config.getOptionalBoolean.withArgs("cache.redis.enabled").returns(dedicated);
    config.getString.withArgs("cache.redis.url").returns(redisUrl);
    config.getString.withArgs("cache.redis.mode").returns("standalone");

    const logger = { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
    const scheduler = dedicated ? new BullMQScheduledTaskWakeupScheduler(config, logger, undefined, undefined, "-watchers")
      : new InMemoryScheduledTaskWakeupScheduler(logger);
    const repository = new KnexWatcherRepository(db);
    const notifications: string[] = [];
    let reads = 0;
    const service = new WatcherService(repository, {
      prepare: async (_owner, input) => input,
      observe: async () => ++reads,
      evaluate: async (_watcher, _previous, current) => ({ decision: current === 2 ? "notify" : "quiet", summary: "Two readings." }),
      deliver: async (_watcher, checkId) => { notifications.push(checkId); return checkId; },
    });

    const container = new Container();
    container.bind(CoreTypes.ConfigService).toConstantValue(config);
    container.bind(CoreTypes.LoggerService).toConstantValue(logger);
    container.bind(WatcherWakeups).toConstantValue(new WatcherWakeups(scheduler, logger));
    container.bind(KnexWatcherRepository).toConstantValue(repository);
    container.bind(WatcherService).toConstantValue(service);
    let host: Awaited<ReturnType<typeof startWatcherWorkerHost>> = null;

    try {
      await db.schema.createTable("users", table => table.string("id").primary());
      await db("users").insert({ id: "owner" });
      await up(db);
      await addMatchFacts(db);
      const watcher = await service.create("owner", {
        observe: { kind: "tool", function: "sample", arguments: {} }, schedule: { intervalSeconds: 1 },
        instruction: "Tell me once after two readings", repeat: "once",
      });

      assert.equal(await startWatcherWorkerHost(container, dedicated ? "inline" : "dedicated-worker"), null);
      host = await startWatcherWorkerHost(container, mode);
      assert.ok(host);
      const cutoff = Date.now() + 10_000;
      while (notifications.length === 0 && Date.now() < cutoff) await delay(50);
      assert.equal(notifications.length, 1);
      assert.equal(reads, 2);
      assert.equal((await service.get("owner", watcher.id)).status, "completed");
    } finally {
      await host?.stop();
      await db.destroy();
    }
  });
});
