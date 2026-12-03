import { expect } from "chai";
import type { Options, Store } from "express-rate-limit";
import { createConfigService } from "../../../config/config.js";
import type { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import { RedisClientManagerImpl } from "../../cache/RedisClientManagerImpl.js";
import { RedisRateLimitStoreFactory } from "./RedisRateLimitStoreFactory.js";

const enabled = process.env.RUN_REDIS_ROUTING_INTEGRATION === "1";
const describeRedis = enabled ? describe : describe.skip;

describeRedis("RedisRateLimitStoreFactory integration", function () {
  this.timeout(10_000);
  const redisUrl = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:16379";
  const logger: LoggerService = {
    debug() {},
    error() {},
    info() {},
    warn() {},
  };
  const config = createConfigService({
    nodeEnv: "test",
    cache: {
      redis: {
        enabled: true,
        mode: "standalone",
        url: redisUrl,
        password: "",
      },
    },
  });
  let redis: RedisClientManagerImpl;

  beforeEach(async () => {
    redis = new RedisClientManagerImpl(logger, config);
    await redis.connect();
    await redis.getClient().flushDb();
  });

  afterEach(async () => {
    await redis.disconnect();
  });

  it("aggregates one namespaced limit across independent API instances", async () => {
    const firstStore = createStore("auth-login");
    const secondStore = createStore("auth-login");
    const isolatedStore = createStore("account-recovery");

    expect((await firstStore.increment("client-1")).totalHits).to.equal(1);
    expect((await secondStore.increment("client-1")).totalHits).to.equal(2);
    expect((await isolatedStore.increment("client-1")).totalHits).to.equal(1);
  });

  function createStore(namespace: string): Store {
    const store = new RedisRateLimitStoreFactory(redis, config).create(namespace);
    store.init?.({ windowMs: 60_000 } as Options);
    return store;
  }
});
