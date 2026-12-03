import { expect } from "chai";
import sinon from "sinon";
import { GaiaBackendBuilder, createGaiaBackend } from "./GaiaBackendBuilder.js";
import { GaiaTool, LoggerService } from "../../main.js";
import { McpServersConfig } from "../../core/domain/models/mcp/index.js";
import { LLMProvider } from "../../core/domain/ports/ai/llm/LLMProvider.js";
import express from "express";
import { DatabaseClient } from "../persistence/client/DatabaseClient.js";
import { ConfigService } from "@gaia-framework/config";
import { GaiaBackendContext, GaiaBackendHandle, GaiaServerHandle } from "../types/GaiaBackendOptions.js";
import { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import assert from 'node:assert/strict';
import { configureOpenApiDocumentation } from '../api/openapi/OpenApiDocumentation.js';
import type { HttpApiContract } from '../../shared/http/openapi/HttpApiContract.js';

class TestableGaiaBackendBuilder extends GaiaBackendBuilder {
  readonly createBuilderErrorHandlerSpy = sinon.stub().returns((() => undefined) as any);
  readonly startPreparedBackendServerSpy = sinon.stub().callsFake(async () => ({
    backend: this["preparedBackend"]!,
    server: { listening: true } as any,
    shutdown: sinon.stub().resolves(),
  } satisfies GaiaServerHandle));
  readonly startPreparedBackendServerCalls: Array<{
    app: express.Express | undefined;
    loggerService: LoggerService | undefined;
    databaseClient: DatabaseClient | undefined;
    workerHosts: WorkerHostHandle[];
  }> = [];

  protected override createBuilderErrorHandler() {
    return this.createBuilderErrorHandlerSpy();
  }

  protected override async startPreparedBackendServer() {
    this.startPreparedBackendServerCalls.push({
      app: this["app"],
      loggerService: this["loggerService"],
      databaseClient: this["databaseClient"],
      workerHosts: this["workerHosts"],
    });

    return this.startPreparedBackendServerSpy();
  }
}

type PrepareResultOverrides = {
  apiBasePath?: string;
  app?: express.Express;
  workerHosts?: WorkerHostHandle[];
};

describe("GaiaBackendBuilder", () => {
  let fakePrepare: sinon.SinonStub;
  let createPrepareResult: (overrides?: PrepareResultOverrides) => GaiaBackendHandle;

  it('passes documentation metadata through constructor and setOptions', async () => {
    const first = { info: { title: 'Consumer API', version: '1.0.0' }, servers: [{ url: '/' }] };
    await new GaiaBackendBuilder({ openapi: first }, fakePrepare).prepare();
    expect(fakePrepare.lastCall.args[0].openapi).to.equal(first);

    const second = { info: { title: 'Updated API', version: '2.0.0' } };
    await new GaiaBackendBuilder({ openapi: first }, fakePrepare).setOptions({ openapi: second }).prepare();
    expect(fakePrepare.lastCall.args[0].openapi).to.equal(second);
  });

  it('passes optional media-worker composition through constructor and setOptions', async () => {
    const first = { workerEntrypoint: new URL('file:///voice/worker.js') };

    await new GaiaBackendBuilder({ voiceMedia: first }, fakePrepare).prepare();

    expect(fakePrepare.lastCall.args[0].voiceMedia).to.equal(first);

    const second = { workerEntrypoint: new URL('file:///voice/other.js') };

    await new GaiaBackendBuilder(undefined, fakePrepare).setOptions({ voiceMedia: second }).prepare();

    expect(fakePrepare.lastCall.args[0].voiceMedia).to.equal(second);
  });

  beforeEach(() => {
    createPrepareResult = ({
      apiBasePath = "/api/v1",
      app = express(),
      workerHosts = [],
    } = {}) => {
      const context: GaiaBackendContext = {
        app,
        loggerService: {} as LoggerService,
        configService: {
          getString: sinon.stub().withArgs("apiBasePath").returns(apiBasePath),
        } as unknown as ConfigService,
        databaseClient: {} as DatabaseClient,
        workerHosts,
      };

      return {
        context,
        shutdown: sinon.stub().resolves(),
      };
    };

    fakePrepare = sinon.stub().resolves(createPrepareResult());
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("constructor", () => {
    it("should initialize with options", () => {
      const tool: GaiaTool = { name: "tool1" } as any;
      const mcpServers: McpServersConfig = { servers: { s1: { enabled: true, type: "stdio" } } } as any;
      const actuatorRuntime = { name: "pi", displayName: "Raspberry Pi" };
      const builder = new GaiaBackendBuilder({ tools: [tool], mcpServers, deviceRuntimes: [actuatorRuntime] }, fakePrepare);

      expect(builder["tools"]).to.deep.equal([tool]);
      expect(builder["mcpServers"]).to.deep.equal(mcpServers);
      expect(builder["deviceRuntimes"]).to.deep.equal([actuatorRuntime]);
    });

    it("stores prompt overrides", () => {
      const promptOverrides = { defaultSystemMessage: "Custom GAIA" };
      const builder = new GaiaBackendBuilder({ promptOverrides }, fakePrepare);

      expect(builder["promptOverrides"]).to.deep.equal(promptOverrides);
    });
  });

  describe("addTool", () => {
    it("should add a tool", () => {
      const tool: GaiaTool = { name: "tool2" } as any;
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.addTool(tool);

      expect(builder["tools"]).to.deep.equal([tool]);
    });
  });

  describe("addTools", () => {
    it("should add multiple tools", () => {
      const toolA: GaiaTool = { name: "toolA" } as any;
      const toolB: GaiaTool = { name: "toolB" } as any;
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.addTools([toolA, toolB]);

      expect(builder["tools"]).to.deep.equal([toolA, toolB]);
    });
  });

  describe("addMcpServers", () => {
    it("should add mcpServers", () => {
      const mcpServers: McpServersConfig = { servers: { s2: { enabled: true, type: "stdio" } } } as any;
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.addMcpServers(mcpServers);

      expect(builder["mcpServers"]).to.deep.equal(mcpServers);
    });
  });

  describe("addLLMProvider", () => {
    it("should add an LLM provider", () => {
      const llmA: LLMProvider = { id: "llmA" } as any;
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.addLLMProvider(llmA);

      expect(builder["llmProviders"]).to.deep.equal([llmA]);
    });

    it("should throw on duplicate LLM provider id", () => {
      const llmA: LLMProvider = { id: "llmA" } as any;
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.addLLMProvider(llmA);

      expect(() => builder.addLLMProvider(llmA)).to.throw(/already registered/);
    });
  });

  describe("addLLMProviders", () => {
    it("should add multiple LLM providers", () => {
      const llmA: LLMProvider = { id: "llmA" } as any;
      const llmB: LLMProvider = { id: "llmB" } as any;
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.addLLMProviders([llmA, llmB]);

      expect(builder["llmProviders"]).to.deep.equal([llmA, llmB]);
    });
  });

  describe("addLLMProviderFactory", () => {
    const factory = (id: string) => ({
      id,
      toolApprovals: {
        continuationCodec: {
          version: 1,
          encode: (value: { responseId: string }) => [value],
          decode: (values: readonly unknown[]) => values[0] as { responseId: string },
        },
      },
      create: sinon.stub(),
    });

    it("registers a typed approval-aware provider factory", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      const registration = factory("acme");

      expect(builder.addLLMProviderFactory(registration)).to.equal(builder);
      expect(builder["llmProviderFactories"]).to.deep.equal([registration]);
    });

    it("rejects duplicate instance and factory ids", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.addLLMProvider({ id: "acme" } as LLMProvider);

      expect(() => builder.addLLMProviderFactory(factory("acme"))).to.throw(/already registered/);
    });

    it("rejects malformed factory ids without changing legacy instance registration", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      expect(() => builder.addLLMProviderFactory(factory("Acme Provider"))).to.throw(/Invalid approval-aware/);
      expect(() => builder.addLLMProvider({ id: "legacyProvider" } as LLMProvider)).not.to.throw();
    });
  });

  describe("setOptions", () => {
    it("should set options", () => {
      const tool: GaiaTool = { name: "tool3" } as any;
      const mcpServers: McpServersConfig = { servers: { s3: { enabled: true, type: "stdio" } } } as any;
      const actuatorRuntime = { name: "pi", displayName: "Raspberry Pi" };
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.setOptions({ tools: [tool], mcpServers, deviceRuntimes: [actuatorRuntime] });

      expect(builder["tools"]).to.deep.equal([tool]);
      expect(builder["mcpServers"]).to.deep.equal(mcpServers);
      expect(builder["deviceRuntimes"]).to.deep.equal([actuatorRuntime]);
    });

    it("sets prompt overrides", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      const promptOverrides = { memoryMessagePrefix: "Custom memory context" };

      builder.setOptions({ promptOverrides });

      expect(builder["promptOverrides"]).to.deep.equal(promptOverrides);
    });

    it("should throw on duplicate device runtimes in options", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      expect(() => builder.setOptions({
        deviceRuntimes: [
          { name: "pi", displayName: "Pi A" },
          { name: "pi", displayName: "Pi B" },
        ],
      })).to.throw(/already registered/);
    });
  });

  describe("setPromptOverrides", () => {
    it("sets prompt overrides and remains chainable", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      const promptOverrides = { defaultSystemMessage: "Custom GAIA" };

      expect(builder.setPromptOverrides(promptOverrides)).to.equal(builder);
      expect(builder["promptOverrides"]).to.deep.equal(promptOverrides);
    });

    it("rejects changes after preparation", async () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      await builder.prepare();

      expect(() => builder.setPromptOverrides({ defaultSystemMessage: "Too late" }))
        .to.throw(/cannot be changed after the backend has been prepared/);
    });
  });

  describe("addDeviceRuntime", () => {
    it("should add device runtime metadata", () => {
      const runtime = { name: "pi", displayName: "Raspberry Pi / virtual Pi" };
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      builder.addDeviceRuntime(runtime);

      expect(builder["deviceRuntimes"]).to.deep.equal([runtime]);
    });

    it("should add multiple device runtimes", () => {
      const runtimes = [
        { name: "pi", displayName: "Raspberry Pi / virtual Pi" },
        { name: "workshop", displayName: "Workshop Controller" },
      ];
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      builder.addDeviceRuntimes(runtimes);

      expect(builder["deviceRuntimes"]).to.deep.equal(runtimes);
    });

    it("should throw on duplicate device runtime names", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      builder.addDeviceRuntime({ name: "pi", displayName: "Pi A" });

      expect(() => builder.addDeviceRuntime({ name: "pi", displayName: "Pi B" })).to.throw(/already registered/);
    });
  });

  describe("prepare", () => {
    it("should prepare and set app, loggerService, and databaseClient", async () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      const result = await builder.prepare();

      expect(result).to.equal(builder); // prepare returns the builder instance
      expect(builder["app"]).to.be.a("function"); // Express app is a function
      expect(builder["loggerService"]).to.be.an("object");
      expect(builder["databaseClient"]).to.be.an("object");
      expect(builder["apiBasePath"]).to.equal("/api/v1");
      expect(fakePrepare.calledOnce).to.equal(true);
    });

    it("passes prompt overrides to backend preparation", async () => {
      const promptOverrides = { defaultSystemMessage: "Custom GAIA" };
      const builder = new GaiaBackendBuilder({ promptOverrides }, fakePrepare);

      await builder.prepare();

      expect(fakePrepare.firstCall.args[0].promptOverrides).to.deep.equal(promptOverrides);
    });
  });

  describe("start", () => {
    it("should auto-call prepare when start is called before prepare", async () => {
      const app = express();
      const useSpy = sinon.spy(app, "use");
      fakePrepare.resolves(createPrepareResult({ app }));

      const builder = new TestableGaiaBackendBuilder(undefined, fakePrepare);

      await builder.start();

      expect(fakePrepare.calledOnce).to.equal(true);
      expect(builder.createBuilderErrorHandlerSpy.calledOnce).to.equal(true);
      expect(useSpy.calledOnce).to.equal(true);
      expect(builder.startPreparedBackendServerSpy.calledOnce).to.equal(true);
    });

    it("should throw on double start", async () => {
      const builder = new TestableGaiaBackendBuilder(undefined, fakePrepare);

      await builder.start();

      try {
        await builder.start();

        expect.fail("Expected start to throw on second call");
      } catch (error) {
        expect((error as Error).message).to.equal("Gaia backend has already been started.");
      }
    });

    it("should register the error handler only once", async () => {
      const app = express();
      const useSpy = sinon.spy(app, "use");
      fakePrepare.resolves(createPrepareResult({ app }));

      const builder = new TestableGaiaBackendBuilder(undefined, fakePrepare);

      await builder.start();

      expect(builder.createBuilderErrorHandlerSpy.calledOnce).to.equal(true);
      expect(useSpy.calledOnce).to.equal(true);

      try {
        await builder.start();
      } catch {
        // expected
      }

      expect(builder.createBuilderErrorHandlerSpy.calledOnce).to.equal(true);
      expect(useSpy.calledOnce).to.equal(true);
    });

    it("should pass workerHosts through to the server start", async () => {
      const workerHosts: WorkerHostHandle[] = [
        { stop: sinon.stub().resolves() },
      ];
      fakePrepare.resolves(createPrepareResult({ workerHosts }));

      const builder = new TestableGaiaBackendBuilder(undefined, fakePrepare);

      await builder.start();

      expect(builder.startPreparedBackendServerCalls).to.have.lengthOf(1);
      expect(builder.startPreparedBackendServerCalls[0].workerHosts).to.equal(workerHosts);
    });
  });

  describe("registerRouter", () => {
    function contract(operationId: string): HttpApiContract {
      return { router: 'ConsumerWidgets', paths: { '/': { get: { operationId, summary: 'List widgets', responses: { 204: { description: 'Empty widget list' } } } } } };
    }

    it('allows a corrected registration after a synchronous documentation conflict for either overload', async () => {
      for (const subPath of [undefined, '/widgets']) {
        const app = express();
        configureOpenApiDocumentation(app, { enabled: true, apiBasePath: '/api/v1' });
        const useSpy = sinon.spy(app, 'use');
        fakePrepare.resolves(createPrepareResult({ app }));
        const builder = new GaiaBackendBuilder(undefined, fakePrepare);
        await builder.prepare();
        const router = express.Router();
        const register = (operationId: string) => subPath === undefined
          ? builder.registerRouter(router, { openapi: contract(operationId) })
          : builder.registerRouter(subPath, router, { openapi: contract(operationId) });
        expect(() => register('listModels')).to.throw(/operationId/);
        expect(useSpy.called).to.equal(false);
        expect(() => register('listConsumerWidgets')).not.to.throw();
        expect(useSpy.calledOnce).to.equal(true);
      }
    });

    it('cleans up a rejected preparation and retains valid registrations for a corrected retry', async () => {
      const app = express();
      configureOpenApiDocumentation(app, { enabled: true, apiBasePath: '/api/v1' });
      const failedPreparation = createPrepareResult({ app });
      fakePrepare.resolves(failedPreparation);
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      const router = express.Router();
      const before = express.Router();
      const after = express.Router();
      builder.registerRouter('/before', before);
      builder.registerRouter('/widgets', router, { openapi: contract('listModels') });
      builder.registerRouter('/after', after);
      await assert.rejects(builder.prepare(), /operationId/);
      sinon.assert.calledOnce(failedPreparation.shutdown as sinon.SinonStub);
      expect(builder['pendingMounts']).to.have.length(2);
      expect(() => builder.getApp()).to.throw(/App not initialized/);
      expect(builder['preparedBackend']).to.be.undefined;
      expect(builder['loggerService']).to.be.undefined;
      expect(builder['apiBasePath']).to.be.undefined;
      expect(builder['databaseClient']).to.be.undefined;
      expect(builder['workerHosts']).to.deep.equal([]);
      expect(() => builder.registerRouter('/widgets', router, { openapi: contract('listConsumerWidgets') })).not.to.throw();
      const retryApp = express();
      configureOpenApiDocumentation(retryApp, { enabled: true, apiBasePath: '/api/v1' });
      const retryUse = sinon.spy(retryApp, 'use');
      const successfulPreparation = createPrepareResult({ app: retryApp });
      fakePrepare.resolves(successfulPreparation);
      await builder.prepare();
      expect(builder.getApp()).to.equal(retryApp);
      expect(retryUse.callCount).to.equal(3);
      expect(retryUse.args).to.deep.equal([
        ['/api/v1/before', before],
        ['/api/v1/after', after],
        ['/api/v1/widgets', router],
      ]);
      sinon.assert.notCalled(successfulPreparation.shutdown as sinon.SinonStub);
      await builder.shutdown();
      sinon.assert.calledOnce(failedPreparation.shutdown as sinon.SinonStub);
      sinon.assert.calledOnce(successfulPreparation.shutdown as sinon.SinonStub);
    });

    it('preserves the mounting error and clears prepared state when cleanup also fails', async () => {
      const app = express();
      configureOpenApiDocumentation(app, { enabled: true, apiBasePath: '/api/v1' });
      const failedPreparation = createPrepareResult({ app });
      (failedPreparation.shutdown as sinon.SinonStub).rejects(new Error('Shutdown failed'));
      fakePrepare.resolves(failedPreparation);
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      builder.registerRouter('/widgets', express.Router(), { openapi: contract('listModels') });

      await assert.rejects(builder.prepare(), /Missing or duplicate OpenAPI operationId: listModels/);

      sinon.assert.calledOnce(failedPreparation.shutdown as sinon.SinonStub);
      expect(() => builder.getApp()).to.throw(/App not initialized/);
      expect(builder['preparedBackend']).to.be.undefined;
      expect(builder['loggerService']).to.be.undefined;
      expect(builder['apiBasePath']).to.be.undefined;
      expect(builder['databaseClient']).to.be.undefined;
      expect(builder['workerHosts']).to.deep.equal([]);
      expect(builder['prepared']).to.equal(false);
      expect(builder['pendingMounts']).to.have.length(0);
    });

    it("should allow registering a router before prepare and mount during prepare", async () => {
      const app = express();
      const useSpy = sinon.spy(app, "use");
      fakePrepare.resolves(createPrepareResult({ app }));

      const builder = new GaiaBackendBuilder(undefined, fakePrepare);
      const router = express.Router();

      builder.registerRouter("/sub", router);

      expect(useSpy.called).to.equal(false);

      await builder.prepare();

      expect(useSpy.calledOnce).to.equal(true);
      expect(useSpy.firstCall.args[0]).to.equal("/api/v1/sub");
      expect(useSpy.firstCall.args[1]).to.equal(router);
    });

    it("should register a router at a sub-path", async () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      await builder.prepare();

      builder["app"] = express();
      const useSpy = sinon.spy(builder["app"], "use");

      const router = express.Router();
      builder.registerRouter("/sub", router);

      expect(useSpy.calledOnce).to.equal(true);
      expect(useSpy.firstCall.args[0]).to.equal("/api/v1/sub");
      expect(useSpy.firstCall.args[1]).to.equal(router);
    });

    it("should register a router at the base path", async () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      await builder.prepare();

      builder["app"] = express();
      const useSpy = sinon.spy(builder["app"], "use");

      const router = express.Router();
      builder.registerRouter(router);

      expect(useSpy.calledOnce).to.equal(true);
      expect(useSpy.firstCall.args[0]).to.equal("/api/v1");
      expect(useSpy.firstCall.args[1]).to.equal(router);
    });

    it("should throw on duplicate sub-path registration", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      builder.registerRouter("/sub", express.Router());

      expect(() => builder.registerRouter("sub/", express.Router())).to.throw(
        'Route conflict: The sub-path "/sub" is already registered.',
      );
    });

    it("should throw on duplicate base router registration", () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      builder.registerRouter(express.Router());

      expect(() => builder.registerRouter(express.Router())).to.throw(
        "Route conflict: The base router is already registered.",
      );
    });

    it("should treat '/' as the base router path", async () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      await builder.prepare();

      builder["app"] = express();
      const useSpy = sinon.spy(builder["app"], "use");

      const router = express.Router();
      builder.registerRouter("/", router);

      expect(useSpy.calledOnce).to.equal(true);
      expect(useSpy.firstCall.args[0]).to.equal("/api/v1");
      expect(useSpy.firstCall.args[1]).to.equal(router);
    });

    it("should allow sub-paths without a leading slash", async () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      await builder.prepare();

      builder["app"] = express();
      const useSpy = sinon.spy(builder["app"], "use");

      const router = express.Router();
      builder.registerRouter("sub", router);

      expect(useSpy.calledOnce).to.equal(true);
      expect(useSpy.firstCall.args[0]).to.equal("/api/v1/sub");
      expect(useSpy.firstCall.args[1]).to.equal(router);
    });

    it("should normalize trailing slashes on sub-paths", async () => {
      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      await builder.prepare();

      builder["app"] = express();
      const useSpy = sinon.spy(builder["app"], "use");

      const router = express.Router();
      builder.registerRouter("/sub/", router);

      expect(useSpy.calledOnce).to.equal(true);
      expect(useSpy.firstCall.args[0]).to.equal("/api/v1/sub");
      expect(useSpy.firstCall.args[1]).to.equal(router);
    });

    it("should normalize apiBasePath values without a leading slash", async () => {
      const app = express();
      const useSpy = sinon.spy(app, "use");
      fakePrepare.resolves(createPrepareResult({ apiBasePath: "v1", app }));

      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      builder.registerRouter("sub", express.Router());

      await builder.prepare();

      expect(useSpy.calledOnce).to.equal(true);
      expect(useSpy.firstCall.args[0]).to.equal("/v1/sub");
    });

    it("should normalize trailing slashes on apiBasePath values", async () => {
      const app = express();
      const useSpy = sinon.spy(app, "use");
      fakePrepare.resolves(createPrepareResult({ apiBasePath: "/api/v1/", app }));

      const builder = new GaiaBackendBuilder(undefined, fakePrepare);

      builder.registerRouter(express.Router());

      await builder.prepare();

      expect(useSpy.calledOnce).to.equal(true);
      expect(useSpy.firstCall.args[0]).to.equal("/api/v1");
    });
  });

  describe("createGaiaBackend", () => {
    it("should create builder via createGaiaBackend", () => {
      const tool: GaiaTool = { name: "tool5" } as any;
      const builder = createGaiaBackend({ tools: [tool] });

      expect(builder).to.be.instanceOf(GaiaBackendBuilder);
      expect(builder["tools"]).to.deep.equal([tool]);
    });
  });
});
