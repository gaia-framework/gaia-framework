import { expect } from "chai";
import { createConfigService } from "../../config/config.js";
import { resolveGaiaRuntimeProfile } from "./GaiaRuntimeProfile.js";

describe("resolveGaiaRuntimeProfile", () => {
  it("resolves the backward-compatible standalone process", () => {
    const profile = resolveGaiaRuntimeProfile(
      createConfigService({
        database: { type: "sqlite", sqlite: { filename: ":memory:" } },
        cache: { redis: { enabled: false } },
      }),
      () => "generated-instance",
    );

    expect(profile).to.deep.equal({
      deploymentMode: "standalone",
      processRole: "combined",
      instanceId: "generated-instance",
      distributed: false,
      hostsApi: true,
      hostsWorkers: true,
    });
  });

  it("uses the configured immutable instance identity for distributed roles", () => {
    const profile = resolveGaiaRuntimeProfile(
      createConfigService({
        runtime: {
          deploymentMode: "distributed",
          processRole: "worker",
          instanceId: "pod-uid",
          routing: { provider: "redis" },
          rateLimiting: { provider: "redis" },
        },
        database: {
          type: "pg",
          postgres: {
            host: "postgres",
            user: "gaia",
            password: "secret",
            database: "gaia",
          },
        },
        cache: { redis: { enabled: true } },
        queues: {
          defaultProvider: "bullmq",
          providers: { bullmq: {}, memory: {} },
        },
        userEvents: { deliveryMode: "durable" },
        maintenance: {
          hostMode: "dedicated-worker",
          lock: { enabled: true },
        },
        memory: { indexing: { hostMode: "dedicated-worker" } },
        ai: { embeddings: { indexing: { hostMode: "dedicated-worker" } } },
        conversationRecall: {
          indexing: { hostMode: "dedicated-worker" },
        },
        runs: {
          inMemory: {
            failInterruptedRunsOnStartup: { enabled: false },
          },
        },
      }),
    );

    expect(profile.instanceId).to.equal("pod-uid");
    expect(profile.hostsApi).to.equal(false);
    expect(profile.hostsWorkers).to.equal(true);
  });

  it("keeps the generated identity stable across profile resolution in one process", () => {
    const config = createConfigService({
      database: { type: "sqlite", sqlite: { filename: ":memory:" } },
      cache: { redis: { enabled: false } },
    });

    const firstInstanceId = resolveGaiaRuntimeProfile(config).instanceId;
    const secondInstanceId = resolveGaiaRuntimeProfile(config).instanceId;

    expect(firstInstanceId).to.equal(secondInstanceId);
  });
});
