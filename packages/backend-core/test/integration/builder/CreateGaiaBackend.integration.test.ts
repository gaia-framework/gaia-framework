import { expect } from "chai";
import express from "express";
import { afterEach, describe, it } from "mocha";
import path from "node:path";
import { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import request from "supertest";
import {
  createGaiaBackend,
  GaiaBackendBuilder,
  LLMInfo,
  LLMProvider,
  LLMProviderFactoryRuntime,
  services,
} from "../../../src/main.js";
import type { ToolSpec } from "../../../src/main.js";
import CoreTypes from "../../../src/core/infrastructure/di/types.js";
import type { ModelService } from "../../../src/core/domain/services/models/ModelService.js";
import { getActiveContainer } from "../../../src/infrastructure/runtime/runtimeContext.js";
import { FunctionToolSchema } from "../../../src/core/domain/models/tools/schemas/FunctionToolSchema.js";
import { Tool } from "../../../src/core/infrastructure/ai/tools/base/Tool.js";
import { resetConfigServiceCacheForTests } from "../../../src/config/config.js";
import { hasToolCoordinator } from "../../../src/core/domain/services/runs/RunToolApprovalProviderCapability.js";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

interface CreateGaiaBackendEnvSnapshot {
  GAIA_FRAMEWORK_CONFIG_DIR: string | undefined;
  GAIA_ENV: string | undefined;
  NODE_ENV: string | undefined;
  API_BASE_PATH: string | undefined;
  DATABASE_TYPE: string | undefined;
  SQLITE_FILENAME: string | undefined;
  INITIAL_OWNER_EMAIL: string | undefined;
  INITIAL_OWNER_PASSWORD: string | undefined;
  GAIA_AUTH_EMAIL_ENABLED: string | undefined;
  MAINTENANCE_ENABLED: string | undefined;
  PORT: string | undefined;
  HOST: string | undefined;
  TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY: string | undefined;
}

function captureEnv(): CreateGaiaBackendEnvSnapshot {
  return {
    GAIA_FRAMEWORK_CONFIG_DIR: process.env.GAIA_FRAMEWORK_CONFIG_DIR,
    GAIA_ENV: process.env.GAIA_ENV,
    NODE_ENV: process.env.NODE_ENV,
    API_BASE_PATH: process.env.API_BASE_PATH,
    DATABASE_TYPE: process.env.DATABASE_TYPE,
    SQLITE_FILENAME: process.env.SQLITE_FILENAME,
    INITIAL_OWNER_EMAIL: process.env.INITIAL_OWNER_EMAIL,
    INITIAL_OWNER_PASSWORD: process.env.INITIAL_OWNER_PASSWORD,
    GAIA_AUTH_EMAIL_ENABLED: process.env.GAIA_AUTH_EMAIL_ENABLED,
    MAINTENANCE_ENABLED: process.env.MAINTENANCE_ENABLED,
    PORT: process.env.PORT,
    HOST: process.env.HOST,
    TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY:
      process.env.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY,
  };
}

function restoreEnv(snapshot: CreateGaiaBackendEnvSnapshot): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function configureTestEnv(): void {
  process.env.GAIA_FRAMEWORK_CONFIG_DIR = packageRoot;
  process.env.GAIA_ENV = "test";
  delete process.env.API_BASE_PATH;
  process.env.DATABASE_TYPE = "sqlite";
  process.env.SQLITE_FILENAME = ":memory:";
  process.env.INITIAL_OWNER_EMAIL = "owner@example.test";
  process.env.INITIAL_OWNER_PASSWORD = "TestPassword123!";
  process.env.GAIA_AUTH_EMAIL_ENABLED = "true";
  process.env.MAINTENANCE_ENABLED = "false";
  process.env.TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY = "ab".repeat(32);
  resetConfigServiceCacheForTests();
}

function configureStartupEnv(): void {
  configureTestEnv();
  process.env.PORT = "0";
  process.env.HOST = "127.0.0.1";
}

async function cleanupBuilder(builder?: GaiaBackendBuilder): Promise<void> {
  if (builder) {
    await builder.shutdown();
  }
}

function createTestProvider(id = "integration-test-provider"): LLMProvider {
  return {
    id,
    async getResponse() {
      return {
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
      };
    },
    async getModels(): Promise<LLMInfo[]> {
      return [
        {
          id: `${id}/model`,
          providerModel: `${id}/model`,
          displayName: `Model for ${id}`,
          provider: id,
          type: "llm",
        },
      ];
    },
    async isValidModel(model: string) {
      return model === `${id}/model`;
    },
  };
}

function createTestTool(id = "integration-test-tool"): Tool {
  const schemas: FunctionToolSchema[] = [
    {
      name: `${id}_function`,
      description: `Function exposed by ${id}`,
      parameters: {
        type: "object",
        properties: {},
      },
    },
  ];

  return {
    id,
    description: `Tool used by ${id} integration tests`,
    getFunctionMappings() {
      return {
        [`${id}_function`]: async () => ({ ok: true, toolId: id }),
      };
    },
    getSchemas() {
      return schemas;
    },
    async handle(functionName: string, args: any, userId: string) {
      const mapping = this.getFunctionMappings()[functionName];

      if (!mapping) {
        throw new Error(`Unknown function ${functionName}`);
      }

      return mapping(args, userId);
    },
  };
}

function createTestToolSpec(id = "integration-test-spec-tool"): ToolSpec {
  return {
    id,
    description: `Spec-backed tool used by ${id} integration tests`,
    functions: [
      {
        schema: {
          name: `${id}_function`,
          description: `Function exposed by ${id}`,
          parameters: {
            type: "object",
            properties: {},
          },
        },
        handler: async () => ({ ok: true, toolId: id }),
      },
    ],
  };
}

function registerExternalConsumerStyleRouters(backend: GaiaBackendBuilder): void {
  const nestedRouter = express.Router();
  const baseRouter = express.Router();

  nestedRouter.get("/foo", (_req, res) => {
    res.json({ message: "Foo endpoint" });
  });

  baseRouter.get("/bar", (_req, res) => {
    res.json({ message: "Bar at base path" });
  });

  backend.registerRouter("/custom-router", nestedRouter);
  backend.registerRouter(baseRouter);
}

function expectRuntimeContextToBeCleared(): void {
  expect(() => getActiveContainer()).to.throw(
    "GAIA runtime context has not been initialized. Initialize the backend runtime before accessing container-backed services.",
  );
}

describe("createGaiaBackend integration tests", function () {
  this.timeout(10_000);

  let builder: GaiaBackendBuilder | undefined;
  let envSnapshot: CreateGaiaBackendEnvSnapshot;

  afterEach(async () => {
    await cleanupBuilder(builder);
    builder = undefined;

    if (envSnapshot) {
      restoreEnv(envSnapshot);
    }
  });

  it("starts through the public builder API, serves a custom route, and shuts down cleanly", async () => {
    envSnapshot = captureEnv();
    configureStartupEnv();

    builder = createGaiaBackend();

    const router = express.Router();
    router.get("/ping", (_req, res) => {
      res.status(200).json({ ok: true });
    });

    builder.registerRouter("smoke", router);

    const server = await builder.start();
    const address = server.address();

    expect(server.listening).to.equal(true);
    expect(address).to.not.be.null;
    expect(typeof address).to.not.equal("string");

    const socketAddress = address as AddressInfo;

    await request(`http://127.0.0.1:${socketAddress.port}`)
      .get("/api/v1/smoke/ping")
      .expect(200)
      .expect({ ok: true });
  });

  it("starts function and object plugins registered with public services before runtime initialization", async () => {
    envSnapshot = captureEnv();
    configureStartupEnv();

    builder = createGaiaBackend();
    expectRuntimeContextToBeCleared();

    builder.registerPlugin((backend) => {
      const router = express.Router();

      router.get("/status", (_req, res) => {
        res.status(200).json({ plugin: "ready" });
      });

      backend.registerRouter("plugin", router);
    }, services);

    const objectPlugin = {
      name: "integration-object-plugin",
      register(backend: GaiaBackendBuilder) {
        const router = express.Router();
        router.get("/status", (_req, res) => {
          res.status(200).json({ plugin: "object-ready" });
        });

        backend.registerRouter("object-plugin", router);
      },
    };

    builder.registerPlugin(objectPlugin, services);
    expect(() => builder!.registerPlugin(objectPlugin, services)).to.throw("already registered");

    const server = await builder.start();
    const address = server.address() as AddressInfo;

    await request(`http://127.0.0.1:${address.port}`)
      .get("/api/v1/plugin/status")
      .expect(200)
      .expect({ plugin: "ready" });

    await request(`http://127.0.0.1:${address.port}`)
      .get("/api/v1/object-plugin/status")
      .expect(200)
      .expect({ plugin: "object-ready" });
  });

  it("registers an external LLM provider during prepare so it is available in the runtime container", async () => {
    envSnapshot = captureEnv();
    configureTestEnv();

    const provider = createTestProvider();

    builder = createGaiaBackend();
    builder.addLLMProvider(provider);

    await builder.prepare();

    const providers = getActiveContainer().getAll<LLMProvider>(CoreTypes.LLMProvider);

    expect(providers.some((registeredProvider) => registeredProvider.id === provider.id)).to.equal(true);
  });

  it("creates an approval-aware external provider after Core DI is ready", async () => {
    envSnapshot = captureEnv();
    configureTestEnv();

    let receivedRuntime: LLMProviderFactoryRuntime<{ responseId: string }> | undefined;
    let createdProvider: LLMProvider | undefined;
    builder = createGaiaBackend().addLLMProviderFactory<{ responseId: string }>({
      id: "approval-fixture",
      toolApprovals: {
        continuationCodec: {
          version: 1,
          encode: value => [{ responseId: value.responseId }],
          decode: values => ({ responseId: String((values[0] as { responseId: string }).responseId) }),
        },
      },
      create: async runtime => {
        receivedRuntime = runtime;
        createdProvider = Object.freeze(createTestProvider("approval-fixture"));
        return createdProvider;
      },
    });

    await builder.prepare();

    const provider = getActiveContainer()
      .getAll<LLMProvider>(CoreTypes.LLMProvider)
      .find(candidate => candidate.id === "approval-fixture");
    expect(receivedRuntime?.toolCalls).to.not.be.undefined;
    expect(provider).to.equal(createdProvider);
    expect(hasToolCoordinator(provider!)).to.equal(true);
    expect((await provider?.getModels())?.[0]?.provider).to.equal("approval-fixture");
    expect(await getActiveContainer().get<ModelService>(CoreTypes.ModelService)
      .isValidModel("approval-fixture/model")).to.equal(true);
  });

  it("rejects a factory that returns a different provider identity", async () => {
    envSnapshot = captureEnv();
    configureTestEnv();

    builder = createGaiaBackend().addLLMProviderFactory<null>({
      id: "approval-fixture",
      toolApprovals: {
        continuationCodec: {
          version: 1,
          encode: () => [],
          decode: () => null,
        },
      },
      create: () => createTestProvider("different-provider"),
    });

    let failure: unknown;
    try {
      await builder.prepare();
    } catch (error) {
      failure = error;
    }
    expect((failure as Error).message).to.equal(
      'LLM provider factory "approval-fixture" returned provider "different-provider".',
    );
    expectRuntimeContextToBeCleared();
  });

  it("registers an external tool during prepare so it is available in the runtime container", async () => {
    envSnapshot = captureEnv();
    configureTestEnv();

    const tool = createTestTool();

    builder = createGaiaBackend();
    builder.addTool(tool);

    await builder.prepare();

    const tools = getActiveContainer().getAll<Tool>(CoreTypes.ToolSymbol);

    expect(tools.some((registeredTool) => registeredTool.id === tool.id)).to.equal(true);
  });

  it("starts through createGaiaBackend(options) and wires external providers and tools from constructor options", async () => {
    envSnapshot = captureEnv();
    configureStartupEnv();

    const provider = createTestProvider("options-provider");
    const tool = createTestTool("options-tool");
    const router = express.Router();

    router.get("/ping", (_req, res) => {
      res.status(200).json({ ok: true, source: "options" });
    });

    builder = createGaiaBackend({
      llmProviders: [provider],
      tools: [tool],
    });
    builder.registerRouter("options", router);

    const server = await builder.start();
    const address = server.address() as AddressInfo;
    const container = getActiveContainer();
    const providers = container.getAll<LLMProvider>(CoreTypes.LLMProvider);
    const tools = container.getAll<Tool>(CoreTypes.ToolSymbol);

    expect(providers.some((registeredProvider) => registeredProvider.id === provider.id)).to.equal(true);
    expect(tools.some((registeredTool) => registeredTool.id === tool.id)).to.equal(true);

    await request(`http://127.0.0.1:${address.port}`)
      .get("/api/v1/options/ping")
      .expect(200)
      .expect({ ok: true, source: "options" });
  });

  it("allows prepare followed by repeated shutdown without leaking runtime context", async () => {
    envSnapshot = captureEnv();
    configureTestEnv();

    builder = createGaiaBackend();

    await builder.prepare();
    await builder.shutdown();
    await builder.shutdown();

    expectRuntimeContextToBeCleared();
  });

  it("allows start followed by repeated shutdown and closes the server cleanly", async () => {
    envSnapshot = captureEnv();
    configureStartupEnv();

    builder = createGaiaBackend();

    const server = await builder.start();

    await builder.shutdown();
    await builder.shutdown();

    expect(server.listening).to.equal(false);
    expectRuntimeContextToBeCleared();
  });

  it("supports the chained external-consumer builder composition pattern with tools, provider, and routers", async () => {
    envSnapshot = captureEnv();
    configureStartupEnv();

    const provider = createTestProvider("example-provider");
    const classTool = createTestTool("hello-world-tool");
    const specTool = createTestToolSpec("news-tool");

    builder = createGaiaBackend()
      .addTools([specTool, classTool])
      .addLLMProvider(provider)
      .configureRouters(registerExternalConsumerStyleRouters);

    const server = await builder.start();
    const address = server.address() as AddressInfo;
    const container = getActiveContainer();
    const providers = container.getAll<LLMProvider>(CoreTypes.LLMProvider);
    const tools = container.getAll<Tool>(CoreTypes.ToolSymbol);

    expect(providers.some((registeredProvider) => registeredProvider.id === provider.id)).to.equal(true);
    expect(tools.some((registeredTool) => registeredTool.id === classTool.id)).to.equal(true);
    expect(tools.some((registeredTool) => registeredTool.id === specTool.id)).to.equal(true);

    await request(`http://127.0.0.1:${address.port}`)
      .get("/api/v1/custom-router/foo")
      .expect(200)
      .expect({ message: "Foo endpoint" });

    await request(`http://127.0.0.1:${address.port}`)
      .get("/api/v1/bar")
      .expect(200)
      .expect({ message: "Bar at base path" });
  });
});
