import { expect } from "chai";
import express from "express";
import { afterEach, describe, it } from "mocha";
import sinon from "sinon";
import request from "supertest";
import { createConfigService } from "../../../src/config/config.js";
import { GaiaBackendBuilder } from "../../../src/infrastructure/builders/GaiaBackendBuilder.js";
import { createGaiaBackendContext, createGaiaBackendHandle } from "../../../src/infrastructure/bootstrap/gaiaBackendLifecycle.js";
import { LoggerService, Plugin, Services } from "../../../src/main.js";
import { DatabaseClient } from "../../../src/infrastructure/persistence/client/DatabaseClient.js";

function createLoggerService(): LoggerService {
  return {
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
  } as unknown as LoggerService;
}

function createPrepareGaiaBackendHandle(apiBasePath = "/api/v1") {
  return async () => {
    const configService = createConfigService({
      apiBasePath,
      nodeEnv: "test",
      database: {
        type: process.env.DATABASE_TYPE ?? "sqlite",
        postgres: {
          host: process.env.POSTGRES_DATABASE_URL ?? "localhost",
          user: process.env.POSTGRES_USER ?? "postgres",
          password: process.env.POSTGRES_PASSWORD ?? "postgres",
          port: Number(process.env.POSTGRES_PORT ?? 5432),
          database: process.env.POSTGRES_DATABASE_NAME ?? "gaia",
          ssl: {
            enabled: false,
            caCertPath: "",
            rejectUnauthorized: true,
          },
        },
        sqlite: {
          filename: process.env.SQLITE_FILENAME ?? ":memory:",
        },
      },
    });

    return createGaiaBackendHandle(createGaiaBackendContext({
      loggerService: createLoggerService(),
      configService,
      databaseClient: {
        disconnect: sinon.stub().resolves(),
      } as unknown as DatabaseClient,
      appFactory: () => express(),
    }));
  };
}

describe("GaiaBackendBuilder builder integration tests", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("serves a registered router through the prepared app at the normalized apiBasePath", async () => {
    const builder = new GaiaBackendBuilder(undefined, createPrepareGaiaBackendHandle("v1"));
    const router = express.Router();

    router.get("/ping", (_req, res) => {
      res.status(200).json({ ok: true });
    });

    builder.registerRouter("custom", router);
    await builder.prepare();

    const response = await request(builder.getApp())
      .get("/v1/custom/ping")
      .expect(200);

    expect(response.status).to.equal(200);
    expect(response.body).to.deep.equal({ ok: true });
  });

  it("serves routers registered by a plugin through the prepared app", async () => {
    const builder = new GaiaBackendBuilder(undefined, createPrepareGaiaBackendHandle());
    const plugin: Plugin = (backend) => {
      const router = express.Router();

      router.get("/status", (_req, res) => {
        res.status(200).json({ plugin: "ready" });
      });

      backend.registerRouter("plugin", router);
    };
    const services = {
      logger: createLoggerService(),
    } as unknown as Services;

    builder.registerPlugin(plugin, services);
    await builder.prepare();

    const response = await request(builder.getApp())
      .get("/api/v1/plugin/status")
      .expect(200);

    expect(response.status).to.equal(200);
    expect(response.body).to.deep.equal({ plugin: "ready" });
  });

  it("serves a base router through the prepared app at the configured apiBasePath", async () => {
    const builder = new GaiaBackendBuilder(undefined, createPrepareGaiaBackendHandle("/api/custom/"));
    const router = express.Router();

    router.get("/ready", (_req, res) => {
      res.status(200).json({ base: true });
    });

    builder.registerRouter(router);
    await builder.prepare();

    const response = await request(builder.getApp())
      .get("/api/custom/ready")
      .expect(200);

    expect(response.status).to.equal(200);
    expect(response.body).to.deep.equal({ base: true });
  });
});