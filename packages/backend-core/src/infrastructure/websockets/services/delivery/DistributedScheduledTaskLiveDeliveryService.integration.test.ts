import { expect } from "chai";
import { createConfigService } from "../../../../config/config.js";
import type {
  ScheduledTaskLiveDeliveryRequest,
  ScheduledTaskLiveDeliveryService,
} from "../../../../core/domain/ports/services/scheduling/ScheduledTaskLiveDeliveryService.js";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { RedisClientManagerImpl } from "../../../cache/RedisClientManagerImpl.js";
import type { GaiaRuntimeProfile } from "../../../runtime/GaiaRuntimeProfile.js";
import { DistributedScheduledTaskLiveDeliveryService } from "./DistributedScheduledTaskLiveDeliveryService.js";

const enabled = process.env.RUN_REDIS_ROUTING_INTEGRATION === "1";
const describeRedis = enabled ? describe : describe.skip;

describeRedis("DistributedScheduledTaskLiveDeliveryService integration", function () {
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
    runtime: {
      routing: {
        ownershipTtlMs: 5_000,
        heartbeatIntervalMs: 1_000,
        requestTimeoutMs: 1_000,
        streamRetentionMs: 10_000,
      },
    },
  });
  let redis: RedisClientManagerImpl;
  const services: DistributedScheduledTaskLiveDeliveryService[] = [];

  beforeEach(async () => {
    redis = new RedisClientManagerImpl(logger, config);
    await redis.connect();
    await redis.getClient().flushDb();
  });

  afterEach(async () => {
    await Promise.allSettled(services.splice(0).map(service => service.stop()));
    await redis.disconnect();
  });

  it("fans out to API instances and reports delivery from the matching socket owner", async () => {
    const apiA = createService("api-a", async () => ({ delivered: false }));
    const apiB = createService("api-b", async () => ({ delivered: true }));
    const worker = createService("worker-a", async () => ({ delivered: false }), "worker");
    await Promise.all([apiA.start(), apiB.start()]);

    const result = await worker.deliver(createRequest());

    expect(result).to.deep.equal({ delivered: true });
  });

  it("distinguishes a complete disconnected response from missing API membership", async () => {
    const api = createService("api-a", async () => ({ delivered: false }));
    const worker = createService("worker-a", async () => ({ delivered: false }), "worker");
    await api.start();

    const disconnected = await worker.deliver(createRequest());
    await api.stop();
    const unavailable = await worker.deliver(createRequest());

    expect(disconnected.skippedReason).to.contain("No active websocket connection");
    expect(unavailable.skippedReason).to.contain("No active API instance");
  });

  it("preserves an API-side delivery failure as an unknown outcome", async () => {
    const api = createService("api-a", async () => {
      throw new Error("socket send failed");
    });
    const worker = createService("worker-a", async () => ({ delivered: false }), "worker");
    await api.start();

    const result = await worker.deliver(createRequest());

    expect(result).to.deep.equal({
      delivered: false,
      outcome: "outcome_unknown",
      errorCode: "distributed_delivery_failed",
    });
  });

  function createService(
    instanceId: string,
    deliver: ScheduledTaskLiveDeliveryService["deliver"],
    processRole: "api" | "worker" = "api",
  ): DistributedScheduledTaskLiveDeliveryService {
    const localDeliveryService: ScheduledTaskLiveDeliveryService = { deliver };
    const profile: GaiaRuntimeProfile = {
      deploymentMode: "distributed",
      processRole,
      instanceId,
      distributed: true,
      hostsApi: processRole === "api",
      hostsWorkers: processRole === "worker",
    };
    const service = new DistributedScheduledTaskLiveDeliveryService(
      redis,
      logger,
      localDeliveryService,
      profile,
      config,
    );
    services.push(service);
    return service;
  }

  function createRequest(): ScheduledTaskLiveDeliveryRequest {
    return {
      deliveryAttemptId: "attempt-1",
      deliveryAttemptNumber: 1,
      taskDefinitionId: "task-1",
      userId: "user-1",
      conversationId: "conversation-1",
      message: {
        id: "message-1",
        role: "assistant",
        content: [{ type: "text", text: "Hello" }],
        timestamp: new Date(),
      },
      preferredChannels: ["websocket"],
    };
  }
});
