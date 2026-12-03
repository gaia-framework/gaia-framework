import { expect } from "chai";
import express from "express";
import request from "supertest";
import type { ClientRateLimitInfo, IncrementResponse, Store } from "express-rate-limit";
import type { RateLimitStoreFactory } from "../../../shared/http/RateLimitStoreFactory.js";
import { createGaiaRateLimiter } from "./createGaiaRateLimiter.js";

describe("createGaiaRateLimiter", () => {
  it("fails open for the broad API policy when the shared store is unavailable", async () => {
    const response = await request(createApp("open")).get("/");
    expect(response.status).to.equal(200);
  });

  it("fails closed for a security-sensitive policy when the shared store is unavailable", async () => {
    const response = await request(createApp("closed")).get("/");
    expect(response.status).to.equal(500);
  });

  function createApp(failurePolicy: "open" | "closed") {
    const app = express();
    app.use(createGaiaRateLimiter({
      namespace: "test-policy",
      failurePolicy,
      windowMs: 60_000,
      limit: 10,
    }, new FailingStoreFactory()));
    app.get("/", (_request, response) => response.sendStatus(200));
    return app;
  }
});

class FailingStoreFactory implements RateLimitStoreFactory {
  create(): Store {
    return new FailingStore();
  }
}

class FailingStore implements Store {
  async increment(_key: string): Promise<IncrementResponse> {
    throw new Error("Redis unavailable");
  }

  async decrement(_key: string): Promise<void> {}

  async resetKey(_key: string): Promise<void> {}

  async get(_key: string): Promise<ClientRateLimitInfo | undefined> {
    return undefined;
  }
}
