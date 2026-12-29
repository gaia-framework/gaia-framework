import { personalContextScopes } from '../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { getBundledSubagentPromptTemplates } from '../../../prompts/GaiaPromptTemplateLoader.js';
import { SubagentTool } from '../implementations/subagents/SubagentTool.js';
import { SubagentReportTool } from '../implementations/subagents/SubagentReportTool.js';
import { expect } from "chai";
import sinon from "sinon";
import { ToolRegistry } from "./ToolRegistry.js";
import { SpecTool } from '../base/SpecTool.js';
import { ToolProcessor } from '../processing/ToolProcessor.js';
import { directRealtimeToolSchemas } from './DirectRealtimeToolPolicy.js';
import { RegisteredToolSelectionCatalog } from '../../../services/tools/RegisteredToolSelectionCatalog.js';
import { VoiceToolSelection } from '../../../../application/services/voice/review/VoiceToolSelection.js';
import { SubagentPolicyResolver } from '../../../../application/policies/subagents/SubagentPolicyResolver.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../domain/models/projects/ContextScope.js';
import { createAvailabilityRequest } from '../base/ToolAvailabilityRequest.js';
import { Tool } from "../base/Tool.js";
import { FunctionToolSchema } from "../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { NewsTool } from "../implementations/search/NewsTool.js";
import { ApprovalDemoTool } from '../implementations/approval-demo/ApprovalDemoTool.js';
import { WeatherTool } from "../implementations/weather/WeatherTool.js";
import { ConfigService } from "@gaia-framework/config";

describe("ToolRegistry", () => {
  let toolA: sinon.SinonStubbedInstance<Tool>;
  let toolB: sinon.SinonStubbedInstance<Tool>;
  let registry: ToolRegistry;

  const schemaA: FunctionToolSchema = {
    name: "get_weather",
    description: "Get weather info",
    parameters: {
      type: "object",
      properties: {
        location: { type: "string", description: "Location name" }
      },
      required: ["location"]
    }
  };

  const schemaB: FunctionToolSchema = {
    name: "get_news",
    description: "Get news info",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string", description: "News topic" }
      },
      required: ["topic"]
    }
  };

  it('keeps supporting facts separate from direct readback and rejects hidden or invalid results', () => {
    const weather = new WeatherTool({} as never);
    const project = sinon.stub().returns('Observed rain');
    const functions = weather.getFunctions().map(fn => ({ ...fn, voiceAnswer: undefined, voiceEvidence: project }));
    sinon.stub(weather, 'getFunctions').returns(functions);
    registry.refreshTools([weather]);
    const item = {
      type: 'tool_invocation' as const, toolInvocationId: 'inv', status: 'completed' as const,
      toolId: weather.id, functionName: 'get_current_weather', displayResult: { value: 'rain' },
    };
    expect(registry.readVoiceAnswer(item)).to.be.undefined;
    expect(registry.readVoiceEvidence(item)).to.equal('Observed rain');
    expect(registry.readVoiceEvidence({ ...item, status: 'failed' })).to.be.undefined;
    expect(registry.readVoiceEvidence({ ...item, toolId: 'other' })).to.be.undefined;
    const redactions = [{ path: '$', reason: 'policy' as const }];
    expect(registry.readVoiceEvidence({ ...item, displayResult: { value: 'rain', redactions } })).to.be.undefined;
    sinon.assert.calledOnce(project);
    project.returns('x'.repeat(321));
    expect(registry.readVoiceEvidence(item)).to.be.undefined;
    project.throws();
    expect(registry.readVoiceEvidence(item)).to.be.undefined;
  });

  it('speaks only visible successful outcomes registered by the matching tool', () => {
    const weather = new WeatherTool({} as never);
    const calculator = new ApprovalDemoTool({} as never);
    registry.refreshTools([weather, calculator]);
    const item = { type: 'tool_invocation' as const, toolInvocationId: 'inv', status: 'completed' as const,
      toolId: weather.id, functionName: 'get_current_weather', displayResult: { value: JSON.stringify({
        location: 'Monroe', temperature: '44.7', unit: 'fahrenheit', forecast: ['Clear', null]
      }) } };

    expect(registry.readVoiceAnswer(item)).to.equal('Clear, 44.7 degrees Fahrenheit in Monroe.');
    expect(registry.readVoiceAnswer({ ...item, displayResult: { value: JSON.stringify({
      location: 'Detroit', temperature: '-1.25', unit: 'celsius', forecast: ['Snow', 'Mist']
    }) } })).to.equal('Snow and mist, -1.25 degrees Celsius in Detroit.');
    expect(registry.readVoiceAnswer({ ...item, status: 'failed' })).to.be.undefined;
    expect(registry.readVoiceAnswer({ ...item, toolId: 'other' })).to.be.undefined;
    expect(registry.readVoiceAnswer({ ...item, displayResult: { ...item.displayResult, redactions: [{ path: '$', reason: 'policy' }] } })).to.be.undefined;
    expect(registry.readVoiceAnswer({ ...item, displayResult: { value: 'malformed' } })).to.be.undefined;
    const calculation = { ...item, toolId: calculator.id, functionName: 'approval_required_calculator' };
    expect(registry.readVoiceAnswer({ ...calculation, displayResult: { value: { result: 0 } } })).to.equal('The result is 0.');
    expect(registry.readVoiceAnswer({ ...calculation, displayResult: { value: { result: null } } })).to.be.undefined;
  });

  it('omits spoken weather answers for empty or non-finite temperatures', () => {
    const weather = new WeatherTool({} as never);
    registry.refreshTools([weather]);
    for (const temperature of ['  ', 'NaN', 'Infinity', '-Infinity', '1e309']) {
      const value = { location: 'Detroit', temperature, unit: 'celsius', forecast: ['Snow'] };
      expect(registry.readVoiceAnswer({
        type: 'tool_invocation', toolInvocationId: 'inv', status: 'completed',
        toolId: weather.id, functionName: 'get_current_weather', displayResult: { value }
      }), temperature).to.be.undefined;
    }
  });

  beforeEach(() => {
    const configService = {
      getOptional: sinon.stub().returns(undefined),
    } as unknown as ConfigService;

    toolA = sinon.createStubInstance<Tool>(WeatherTool);
    toolA.getFunctionMappings.returns({ get_weather: async () => "weather" });
    toolA.getSchemas.returns([schemaA]);
    toolA.handle.resolves("weather");

    toolB = sinon.createStubInstance<Tool>(NewsTool);
    toolB.getFunctionMappings.returns({ get_news: async () => "news" });
    toolB.getSchemas.returns([schemaB]);
    toolB.handle.resolves("news");

    // Set constructor.name for getSchemasForTools
    (toolA as any).constructor = { name: "WeatherTool" };
    (toolB as any).constructor = { name: "NewsTool" };

    registry = new ToolRegistry(configService,
      [toolA, toolB] as any,
      personalContextScopes);
  });

  it("should find tool for function name", () => {
    const found = registry.findToolForFunction("get_weather");

    expect(found).to.equal(toolA);

    const foundB = registry.findToolForFunction("get_news");

    expect(foundB).to.equal(toolB);

    const notFound = registry.findToolForFunction("unknown");

    expect(notFound).to.be.undefined;
  });

  it("should get all schemas", () => {
    const schemas = registry.getAllSchemas();

    expect(schemas).to.have.lengthOf(2);
    expect(schemas[0]).to.equal(schemaA);
    expect(schemas[1]).to.equal(schemaB);
  });

  it('keeps explicitly selected tools discoverable without offering them to default chat, agents or voice', async () => {
    toolA.id = 'weather';
    registry.refreshTools([toolA, new SpecTool({
      id: 'news', description: 'News', requiresExplicitSelection: true,
      functions: [{ schema: schemaB, handler: () => 'news' }],
    })]);
    const catalog = new RegisteredToolSelectionCatalog(registry);
    const processor = new ToolProcessor(registry);
    const policy = sinon.createStubInstance(SubagentPolicyResolver);
    policy.isEnabled.returns(true);
    const voice = new VoiceToolSelection(catalog, policy, registry);
    const hosted = async (tools?: { name: string }[]) => voice.hostedCatalog('owner', 'chat', tools, true,
      { id: 'chat', userId: 'owner', title: 'Chat', model: 'model' }, undefined, new AbortController().signal);

    expect(registry.getAllSupportedTools()[1]).to.deep.equal({
      id: 'news', description: 'News', provider: 'gaia-framework', functions: [schemaB],
    });
    expect([...catalog.names()]).to.include.members(['news', 'get_news']);
    expect([...catalog.names('implicit')]).to.include.members(['weather', 'get_weather', 'web_search_preview'])
      .and.not.include('news').and.not.include('get_news');
    expect(await registry.resolveForUser('owner')).to.deep.equal([{ name: 'get_weather' }]);
    expect(processor.getSchemasForTools(null)).to.deep.equal([schemaA]);
    expect(directRealtimeToolSchemas(registry)).to.deep.equal([schemaA]);
    expect((await hosted()).functions.map(fn => fn.name)).to.include('get_weather').and.not.include('get_news');

    for (const name of ['news', 'get_news']) {
      const requested = [{ name }];
      const selected = await registry.resolveForUser('owner', requested);
      expect(selected).to.deep.equal([{ name: 'get_news' }]);
      expect(processor.getSchemasForTools(requested)).to.deep.equal([schemaB]);
      expect(directRealtimeToolSchemas(registry, selected)).to.deep.equal([schemaB]);
      expect((await hosted(voice.resolve(requested))).functions).to.deep.equal([schemaB]);
    }
  });

  it('expands selected groups and filters each function for the requesting user', async () => {
    const available = sinon.stub<[string, string], Promise<boolean>>()
      .callsFake(async (_name, userId) => userId === 'owner');
    toolA.isAvailableForUser = available;
    Reflect.set(toolA, 'id', 'weather');

    expect(await registry.resolveForUser('owner', [{ name: 'weather' }]))
      .to.deep.equal([{ name: 'get_weather' }]);
    expect(await registry.resolveForUser('other', [{ name: 'weather' }]))
      .to.deep.equal([]);
    expect(await registry.resolveForUser('other'))
      .to.deep.equal([{ name: 'get_news' }]);
    expect(await registry.resolveForUser('owner', []))
      .to.deep.equal([]);
  });

  it('keeps memory and outstanding work out of Fresh catalogs, including assistant and provider references', async () => {
    const fresh = { ...PERSONAL_CONTEXT_SCOPE, fresh: true as const };
    const allowed = sinon.stub<[string, string], Promise<boolean>>().resolves(true);
    toolB.isAvailableForUser = allowed;
    toolB.id = 'insights';
    toolB.getFunctionMappings.returns({ list_insights: async () => [], related_read: async () => [] });
    toolB.getSchemas.returns([{ ...schemaB, name: 'list_insights' }, { ...schemaB, name: 'related_read' }]);
    const scoped = new ToolRegistry(sinon.createStubInstance(ConfigService), [toolA, toolB], {
      ...personalContextScopes,
      resolve: async () => fresh,
    });

    const selection = ['get_weather', 'insights', 'list_insights', 'query_memory', 'find_work', 'conversationRecall',
      'get_adaptive_identity', 'web_search_preview'].map(name => ({ name }));
    expect(await scoped.resolveForUser('owner', undefined, 'fresh-chat')).to.deep.equal([{ name: 'get_weather' }]);
    expect(await scoped.resolveForUser('owner', selection, 'fresh-chat')).to.deep.equal([
      { name: 'get_weather' }, { name: 'web_search_preview' },
    ]);
    const request = createAvailabilityRequest('owner', 'fresh-chat', fresh);
    expect(await scoped.isAvailableForUser('list_insights', 'owner', request)).to.equal(false);
    expect(await scoped.isAvailableForUser('related_read', 'owner', request)).to.equal(false);
    expect(await scoped.isAvailableForUser('get_weather', 'owner', request)).to.equal(true);
    sinon.assert.notCalled(allowed);
  });

  it('honors the account Fresh default before a Realtime call has a conversation ID', async () => {
    toolB.id = 'memory';
    toolB.getFunctionMappings.returns({ query_memory: async () => [] });
    toolB.getSchemas.returns([{ ...schemaB, name: 'query_memory' }]);
    const scoped = new ToolRegistry(sinon.createStubInstance(ConfigService), [toolA, toolB], {
      ...personalContextScopes,
      resolve: async (_userId, conversationId) => conversationId
        ? PERSONAL_CONTEXT_SCOPE
        : { ...PERSONAL_CONTEXT_SCOPE, fresh: true },
    });

    expect(await scoped.resolveForUser('owner')).to.deep.equal([{ name: 'get_weather' }]);
    const assistant = [{ name: 'memory' }];
    expect(await scoped.resolveForUser('owner', assistant)).to.deep.equal([]);
    expect(await scoped.resolveForUser('owner', assistant, 'regular-chat')).to.deep.equal([{ name: 'query_memory' }]);
    expect(await scoped.resolveForUser('owner', assistant, undefined, PERSONAL_CONTEXT_SCOPE))
      .to.deep.equal([{ name: 'query_memory' }]);
  });

  it('retains authorized explicit tool lookup in both ordinary and on-request chats', async () => {
    const allowed = sinon.stub<[string, string], Promise<boolean>>().resolves(true);
    toolB.isAvailableForUser = allowed;
    toolB.id = 'memory';
    toolB.getFunctionMappings.returns({ query_memory: async () => [] });
    toolB.getSchemas.returns([{ ...schemaB, name: 'query_memory' }]);

    for (const scope of [PERSONAL_CONTEXT_SCOPE, { ...PERSONAL_CONTEXT_SCOPE, workUpdates: 'on_request' as const }]) {
      expect(await registry.resolveForUser('owner', [{ name: 'memory' }], 'chat', scope))
        .to.deep.equal([{ name: 'query_memory' }]);
      expect(await registry.isAvailableForUser('query_memory', 'owner', createAvailabilityRequest('owner', 'chat', scope)))
        .to.equal(true);
    }
    sinon.assert.callCount(allowed, 4);
  });

  it('rechecks changing account eligibility without mutating the singleton catalog', async () => {
    const available = sinon.stub<[string, string], Promise<boolean>>().resolves(true);
    toolA.isAvailableForUser = available;

    expect(await registry.resolveForUser('owner')).to.have.length(2);

    available.resolves(false);

    expect(await registry.resolveForUser('owner')).to.deep.equal([{ name: 'get_news' }]);

    expect(registry.getAllSchemas()).to.deep.equal([schemaA, schemaB]);
  });

  it('preserves provider-native selections while excluding disabled and unauthorized GAIA tools', async () => {
    Reflect.set(toolA, 'id', 'weather');
    Reflect.set(toolB, 'id', 'news');
    toolA.getEnabledOverride = sinon.stub<[], boolean | undefined>().returns(false);
    toolB.isAvailableForUser = sinon.stub<[string, string], Promise<boolean>>().resolves(false);
    const native = ['web_search_preview', 'code_interpreter', 'computer_use_preview']
      .map(name => ({ name }));
    const selected = [...native, { name: 'weather' }, { name: 'get_weather' }, { name: 'get_news' }];

    expect(await registry.resolveForUser('owner', selected)).to.deep.equal(native);

    expect(selected).to.have.length(6);
    expect(registry.findToolForFunction('web_search_preview')).to.be.undefined;

    expect(await registry.isAvailableForUser('web_search_preview', 'owner')).to.equal(false);
  });

  it('keeps manager and worker reporting schemas out of ordinary tools while honoring explicit selection', () => {
    const config = sinon.createStubInstance(ConfigService);
    const manager = new SubagentTool(null!, null!, null!, getBundledSubagentPromptTemplates());
    const reporter = new SubagentReportTool(null!, config);
    const scoped = new ToolRegistry(config,
      [toolA, manager, reporter],
      personalContextScopes);
    expect(scoped.getAllSchemas().map(schema => schema.name)).to.deep.equal(['get_weather']);
    expect(scoped.getSchemasForReferences(['subagents']).map(schema => schema.name))
      .to.include('subagent_spawn').and.include('subagent_wait').and.not.include('subagent_report');
    expect(scoped.getSchemasForReferences(['subagent_progress']).map(schema => schema.name)).to.deep.equal(['subagent_report']);
    expect(scoped.getSchemasForReferences(['subagent_report']).map(schema => schema.name)).to.deep.equal(['subagent_report']);
    expect(scoped.getSchemasForReferences(['subagent_wait']).map(schema => schema.name)).to.deep.equal(['subagent_wait']);
  });

  it("should refresh tools after late external tool binding", () => {
    const configService = {
      getOptional: sinon.stub().returns(undefined),
    } as unknown as ConfigService;
    const lateRegistry = new ToolRegistry(configService,
      [toolA] as any,
      personalContextScopes);

    expect(lateRegistry.findToolForFunction("get_news")).to.be.undefined;

    lateRegistry.refreshTools([toolA, toolB] as any);

    expect(lateRegistry.findToolForFunction("get_news")).to.equal(toolB);
  });

  it("should get schemas for specific tools by tool name", () => {
    const schemas = registry.getSchemasForTools(["WeatherTool"]);

    expect(schemas).to.have.lengthOf(1);
    expect(schemas[0]).to.equal(schemaA);

    const schemasB = registry.getSchemasForTools(["NewsTool"]);

    expect(schemasB).to.have.lengthOf(1);
    expect(schemasB[0]).to.equal(schemaB);

    const schemasNone = registry.getSchemasForTools(["UnknownTool"]);

    expect(schemasNone).to.have.lengthOf(0);
  });

  it("should get tools for function names", () => {
    const tools = registry.getToolsForFunctionNames(["get_weather"]);

    expect(tools).to.have.lengthOf(1);
    expect(tools[0]).to.equal(toolA);

    const toolsBoth = registry.getToolsForFunctionNames(["get_weather", "get_news"]);

    expect(toolsBoth).to.have.lengthOf(2);
    expect(toolsBoth).to.include(toolA);
    expect(toolsBoth).to.include(toolB);

    const toolsNone = registry.getToolsForFunctionNames(["unknown"]);

    expect(toolsNone).to.have.lengthOf(0);
  });

  it("should get schemas for function names", () => {
    const schemas = registry.getSchemasForFunctionNames(["get_weather"]);

    expect(schemas).to.have.lengthOf(1);
    expect(schemas[0]).to.equal(schemaA);

    const schemasBoth = registry.getSchemasForFunctionNames(["get_weather", "get_news"]);

    expect(schemasBoth).to.have.lengthOf(2);
    expect(schemasBoth).to.include(schemaA);
    expect(schemasBoth).to.include(schemaB);

    const schemasNone = registry.getSchemasForFunctionNames(["unknown"]);

    expect(schemasNone).to.have.lengthOf(0);
  });

  it("should get argument display policy for a function name", () => {
    (toolA as any).getArgumentDisplayPolicy = sinon.stub().returns({
      get_weather: {
        fields: {
          apiKey: { visibility: "secret" },
        },
      },
    });

    expect(registry.getArgumentDisplayPolicyForFunction("get_weather")).to.deep.equal({
      fields: {
        apiKey: { visibility: "secret" },
      },
    });
  });

  describe("enablement precedence", () => {
    function createRegistryWith(
      configGetOptional: sinon.SinonStub,
      tools: Tool[],
    ): ToolRegistry {
      const configService = {
        getOptional: configGetOptional,
      } as unknown as ConfigService;

      return new ToolRegistry(configService,
      tools as any,
      personalContextScopes);
    }

    function makeTool(params: {
      id: string;
      functionName: string;
      enabledOverride?: boolean | undefined;
    }): Tool {
      const schema: FunctionToolSchema = {
        name: params.functionName,
        description: "test",
        parameters: { type: "object", properties: {} },
      };

      const tool: any = {
        id: params.id,
        description: "test tool",
        getFunctionMappings: sinon.stub().returns({
          [params.functionName]: async () => "ok",
        }),
        getSchemas: sinon.stub().returns([schema]),
        handle: sinon.stub().resolves("ok"),
      };

      if (params.enabledOverride !== undefined) {
        tool.getEnabledOverride = sinon.stub().returns(params.enabledOverride);
      }

      return tool as Tool;
    }

    it("uses getEnabledOverride(false) even if config enables", () => {
      const tool = makeTool({
        id: "weather",
        functionName: "get_weather",
        enabledOverride: false,
      });

      const getOptional = sinon.stub();
      getOptional.withArgs("tools.defaults.enabled").returns(true);
      getOptional.withArgs("tools.capabilities.weather.enabled").returns(true);

      const registry = createRegistryWith(getOptional, [tool]);

      expect(registry.findToolForFunction("get_weather")).to.be.undefined;
    });

    it("uses getEnabledOverride(true) even if config disables", () => {
      const tool = makeTool({
        id: "weather",
        functionName: "get_weather",
        enabledOverride: true,
      });

      const getOptional = sinon.stub();
      getOptional.withArgs("tools.capabilities.weather.enabled").returns(false);
      getOptional.withArgs("tools.defaults.enabled").returns(false);

      const registry = createRegistryWith(getOptional, [tool]);

      expect(registry.findToolForFunction("get_weather")).to.equal(tool);
    });

    it("uses tools.capabilities.<id>.enabled instead of the global default", () => {
      const tool = makeTool({
        id: "weather",
        functionName: "get_weather",
      });

      const getOptional = sinon.stub();
      getOptional.withArgs("tools.capabilities.weather.enabled").returns(false);
      getOptional.withArgs("tools.defaults.enabled").returns(true);

      const registry = createRegistryWith(getOptional, [tool]);

      expect(registry.findToolForFunction("get_weather")).to.be.undefined;
      expect(getOptional.getCalls().map(call => call.args[0])).to.deep.equal([
        "tools.defaults.enabled",
        "tools.capabilities.weather.enabled",
      ]);
    });

    it("falls back to tools.defaults.enabled when no per-tool config exists", () => {
      const tool = makeTool({
        id: "weather",
        functionName: "get_weather",
      });

      const getOptional = sinon.stub();
      getOptional.withArgs("tools.defaults.enabled").returns(false);

      const registry = createRegistryWith(getOptional, [tool]);

      expect(registry.findToolForFunction("get_weather")).to.be.undefined;
    });

    it("enables News and Tavily independently", () => {
      const news = makeTool({ id: "news", functionName: "get_web_headlines" });
      const tavily = makeTool({ id: "tavily", functionName: "tavily_search" });
      const getOptional = sinon.stub();
      getOptional.withArgs("tools.defaults.enabled").returns(false);
      getOptional.withArgs("tools.capabilities.news.enabled").returns(true);
      getOptional.withArgs("tools.capabilities.tavily.enabled").returns(false);

      const independentRegistry = createRegistryWith(getOptional, [news, tavily]);

      expect(independentRegistry.findToolForFunction("get_web_headlines")).to.equal(news);
      expect(independentRegistry.findToolForFunction("tavily_search")).to.be.undefined;

      getOptional.withArgs("tools.capabilities.news.enabled").returns(false);
      getOptional.withArgs("tools.capabilities.tavily.enabled").returns(true);

      expect(independentRegistry.findToolForFunction("get_web_headlines")).to.be.undefined;
      expect(independentRegistry.findToolForFunction("tavily_search")).to.equal(tavily);
    });

    it("resolves a selected tool collection or an individual function without widening access", () => {
      const weather = makeTool({ id: "weather", functionName: "get_weather" });
      const news = makeTool({ id: "news", functionName: "get_web_headlines" });
      const registry = createRegistryWith(sinon.stub().returns(true), [weather, news]);

      expect(registry.getSchemasForReferences(["weather"]).map(schema => schema.name))
        .to.deep.equal(["get_weather"]);
      expect(registry.getSchemasForReferences(["get_web_headlines"]).map(schema => schema.name))
        .to.deep.equal(["get_web_headlines"]);
      expect(registry.getSchemasForReferences(["missing"]))
        .to.deep.equal([]);
    });
  });
});
