import { personalContextScopes } from '../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { expect } from "chai";
import sinon from "sinon";
import WebSocket from "ws";
import { DefaultToolExecutor } from "../executors/DefaultToolExecutor.js";
import { RealtimeWorkingContextRegistry } from "../../../../application/services/realtime/RealtimeWorkingContextRegistry.js";
import { MessageAppServiceImpl } from "../../../../application/services/messages/MessageAppServiceImpl.js";
import { DefaultContentMediaService } from "../../../../application/services/media/DefaultContentMediaService.js";
import { ConversationServiceImpl } from "../../../../domain/services/conversations/ConversationServiceImpl.js";
import type { SetupEvent } from "../../llm/providers/google/realtime/types.js";
import { ConfigService } from "@gaia-framework/config";
import type { Tool } from "../base/Tool.js";
import { ToolRegistry } from "./ToolRegistry.js";
import { directRealtimeToolSchemas } from "./DirectRealtimeToolPolicy.js";
import { OpenAIRealtimeProvider } from "../../llm/providers/openai/realtime/OpenAIRealtimeProvider.js";
import { XAIRealtimeProvider } from "../../llm/providers/xai/realtime/XAIRealtimeProvider.js";
import { GoogleRealtimeProvider } from "../../llm/providers/google/realtime/GoogleRealtimeProvider.js";

describe("durable tool admission to legacy direct realtime", () => {
  const makeTool = (id: string, name: string, requiresDurableRun = false): Tool => ({
    id, description: name, requiresDurableRun,
    getSchemas: () => [{ name, description: name }],
    getFunctionMappings: () => ({ [name]: async () => "fixture" }),
    handle: async () => "fixture",
  });

  const makeRegistry = (config = sinon.createStubInstance(ConfigService)) => new ToolRegistry(
    config,
    [makeTool("web", "web_search", true), makeTool("weather", "get_weather")],
    personalContextScopes,
  );

  it("keeps all ordinary Run tools available while filtering durable-only schemas on direct sockets", () => {
    const registry = makeRegistry();

    expect(registry.getAllSchemas().map(schema => schema.name)).to.deep.equal(["web_search", "get_weather"]);
    expect(directRealtimeToolSchemas(registry).map(schema => schema.name)).to.deep.equal(["get_weather"]);
    expect(directRealtimeToolSchemas(registry, [{ name: "web" }])).to.deep.equal([]);
    expect(directRealtimeToolSchemas(registry, [])).to.deep.equal([]);
  });

  it("offers weather and excludes managed web in the Google Live session setup", async () => {
    const socket = sinon.createStubInstance(WebSocket);
    socket.on.withArgs("open").yieldsAsync();
    socket.on.withArgs("message").yieldsAsync(Buffer.from('{"setupComplete":{}}'));

    class OfflineGoogleRealtimeProvider extends GoogleRealtimeProvider {
      protected override createSocket(): WebSocket { return socket; }
    }

    const config = sinon.createStubInstance(ConfigService);
    const provider = new OfflineGoogleRealtimeProvider(
      { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() },
      sinon.createStubInstance(DefaultToolExecutor),
      makeRegistry(config),
      { getUserId: () => "owner", getConversationId: () => undefined },
      config,
      { defaultSystemMessage: "Test", memoryMessagePrefix: "", conversationRecapInstructions: "" },
      new RealtimeWorkingContextRegistry(),
      sinon.createStubInstance(MessageAppServiceImpl),
      sinon.createStubInstance(ConversationServiceImpl),
      sinon.createStubInstance(DefaultContentMediaService),
    );

    try {
      await provider.openConnectionIfNotExists("call", { model: "gemini-4-live" });
      const { setup } = JSON.parse(String(socket.send.firstCall.args[0])) as SetupEvent;
      const functions = setup.tools?.flatMap(tool =>
        "functionDeclarations" in tool ? tool.functionDeclarations.map(declaration => declaration.name) : [],
      );

      expect(functions).to.deep.equal(["get_weather"]);
    } finally {
      provider.closeConnection("call");
    }
  });

  for (const Provider of [OpenAIRealtimeProvider, XAIRealtimeProvider]) {
    it(`filters managed web in ${Provider.name} without hiding existing legacy tools`, () => {
      const provider = Object.create(Provider.prototype) as object;
      const registry = makeRegistry();

      Reflect.set(provider, "toolRegistry", registry);

      const method = Reflect.get(provider, "toTools") as () => unknown;
      const tools = method.call(provider);

      expect(JSON.stringify(tools)).to.contain("get_weather");
      expect(JSON.stringify(tools)).not.to.contain("web_search");
    });
  }
});
