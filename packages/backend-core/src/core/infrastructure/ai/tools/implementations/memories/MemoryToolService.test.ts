import { KnexCognitiveMemoryStore } from '../../../../persistence/repositories/memory/KnexCognitiveMemoryStore.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../../domain/models/projects/ContextScope.js';
import assert from 'node:assert/strict';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { MemoryTool } from './MemoryTool.js';
import { expect } from "chai";
import sinon from "sinon";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { MemoryToolService } from "./MemoryToolService.js";
import { MemorySearchAppService } from "../../../../../application/services/memory/MemorySearchAppService.js";
import { MemoryAppService } from "../../../../../application/services/memory/MemoryAppService.js";

describe("MemoryToolService", () => {
  let sandbox: sinon.SinonSandbox;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let memoryAppService: sinon.SinonStubbedInstance<MemoryAppService>;
  let memorySearchAppService: sinon.SinonStubbedInstance<MemorySearchAppService>;
  let service: MemoryToolService;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    logger = sandbox.createStubInstance(WinstonLoggerService);
    memoryAppService = {
      createMemory: sandbox.stub(),
      getUserMemories: sandbox.stub(),
      listMemories: sandbox.stub(),
      updateMemory: sandbox.stub(),
      deleteMemoryForUser: sandbox.stub(),
      clearMemoriesForUser: sandbox.stub(),
      moveMemory: sandbox.stub(),
    };
    memorySearchAppService = {
      search: sandbox.stub(),
      validateSemanticConfiguration: sandbox.stub().resolves(true),
    } as unknown as sinon.SinonStubbedInstance<MemorySearchAppService>;
    service = new MemoryToolService(logger, memoryAppService, memorySearchAppService, { resolve: async (_user, _chat, scope) => scope ?? PERSONAL_CONTEXT_SCOPE, forProject: async () => PERSONAL_CONTEXT_SCOPE });
  });

  it('does not attach unrelated commitments to quiet recall but permits a commitment lookup', async () => {
    const quiet = { ...PERSONAL_CONTEXT_SCOPE, workUpdates: 'on_request' } as const;
    const learned = sandbox.createStubInstance(KnexCognitiveMemoryStore);
    learned.list.resolves([]);
    learned.runReceipts.resolves([]);
    const commitment = {
      id: 'work', conversationId: 'earlier', messageId: 'source', projectId: null, observedAt: 100,
      basis: 'owner_statement', kind: 'prospective', state: 'open', quote: 'I will review the release.',
      verification: '', previousId: null, supersededAt: null, pinned: false,
    } as const;
    learned.list.withArgs('owner', quiet, 'prospective', undefined, false, undefined, 'open').resolves([commitment]);
    learned.list.withArgs('owner', quiet, undefined, undefined, undefined).resolves([commitment]);
    const recall = {
      search: async () => ({ results: [{ messages: [{ messageId: 'source' }] }] }),
    } as unknown as ConstructorParameters<typeof MemoryToolService>[6];
    const tool = new MemoryToolService(logger, memoryAppService, memorySearchAppService, {
      resolve: async () => quiet, forProject: async () => PERSONAL_CONTEXT_SCOPE,
    }, learned, undefined, recall);

    const general = await tool.queryMemory({}, 'owner', 'chat');
    expect(JSON.stringify(general)).not.to.include('review the release');
    sinon.assert.notCalled(learned.runReceipts);

    const movies = await tool.queryMemory({ query: 'movies' }, 'owner', 'chat');
    expect(JSON.stringify(movies)).not.to.include('review the release');
    sinon.assert.neverCalledWith(learned.list, 'owner', quiet, 'prospective');
    const work = await tool.queryMemory({ kind: 'prospective' }, 'owner', 'chat');
    expect(JSON.stringify(work)).to.include('review the release');
  });

  it('issues a destination-specific receipt only for a committed assertion', async () => {
    memoryAppService.createMemory.resolves({saveStatus:'created', assertionVersion:3, id:'saved', userId:'owner',content:'Charts',projectId:'p'});
    const saved = await service.createUserMemory({content:'Charts'},'owner');
    expect(saved).to.include({resourceId:'saved',revision:3,confirmation:'That fact is now in your project memory.'});
    memoryAppService.createMemory.resolves({saveStatus:'already_saved', assertionVersion:4, id:'saved', userId:'owner',content:'Charts'});
    expect(await service.createUserMemory({content:'Charts'},'owner')).to.include({confirmation:'That is already in your personal memory.'});
    memoryAppService.createMemory.rejects(new Error('write failed'));
    expect(await service.createUserMemory({content:'Charts'},'owner')).to.equal('Memory could not be stored at this time');
  });

  afterEach(() => sandbox.restore());

  function personalContext(): ToolExecutionContext {
    return {
      userId: 'user-1',
      runId: 'run-1',
      conversation: { id: 'conversation-1' },
      contextScope: { version: 1, projectId: 'private-project', mode: 'project-only' },
      invocation: { providerToolCallId: 'call-1', functionName: 'create_memory' },
      authorizeDispatch: sandbox.stub().resolves(),
    };
  }

  it('denies memory use in Fresh chat even when invoked directly with a personal destination', async () => {
    const context: ToolExecutionContext = { ...personalContext(), contextScope: { ...PERSONAL_CONTEXT_SCOPE, fresh: true } };
    await assert.rejects(service.createUserMemory({ content: 'Fiction', destination: 'personal' }, 'user-1', undefined, context), /Fresh/);
    await assert.rejects(service.queryMemory({ query: 'fiction' }, 'user-1', undefined, context), /Fresh/);
    sinon.assert.notCalled(memoryAppService.createMemory);
    sinon.assert.notCalled(memorySearchAppService.search);
  });
  it('does not return a learned record revoked while conversation recall was running',async()=>{
    let visible=true;
    const learned={list:async()=>visible?[{id:'old',messageId:'turn',quote:'Revoked fixture.'}]:[],runReceipts:async()=>[],explicitPreferences:async()=>[]};
    const recall={search:async()=>{visible=false;return {results:[]};}};
    const tool=new MemoryToolService(logger,memoryAppService,memorySearchAppService,
      {resolve:async()=>PERSONAL_CONTEXT_SCOPE,forProject:async()=>PERSONAL_CONTEXT_SCOPE},
      learned as unknown as NonNullable<ConstructorParameters<typeof MemoryToolService>[4]>,undefined,
      recall as unknown as NonNullable<ConstructorParameters<typeof MemoryToolService>[6]>);
    const result=await tool.queryMemory({kind:'procedural',query:'fixture'},'owner');
    expect(result.memories).to.be.empty;
    expect(JSON.stringify(result)).not.to.contain('Revoked fixture.');
  });

  it('advertises one creation tool with an optional destination', () => {
    const functions = new MemoryTool(service).getFunctions();
    expect(functions.filter(fn => fn.schema.name.startsWith('create')).map(fn => fn.schema.name)).to.deep.equal(['create_memory']);
    expect(functions.find(fn => fn.schema.name === 'create_memory')?.schema.parameters?.required).to.deep.equal(['content']);
  });

  for (const mode of ['default', 'project-only'] as const) {
    for (const destination of [undefined, 'current', 'personal'] as const) {
      if (mode === 'project-only' && destination === 'personal') continue;
      it(`saves ${destination ?? 'omitted'} directly from a ${mode} project`, async () => {
        const scope = { version: 1, projectId: 'project', mode } as const;
        const context = { userId: 'user-1', conversation: { id: 'chat' }, contextScope: scope };
        const projectId = destination === 'personal' ? null : 'project';
        memoryAppService.createMemory.resolves({ saveStatus: 'created', id: 'memory-1', content: 'Use metric', userId: 'user-1', projectId });
        const result = await service.createUserMemory({ content: 'Use metric', destination }, 'user-1', undefined, context);

        expect(result).to.deep.equal({ message: "Memory created successfully", memoryId: 'memory-1', status: 'created', destination: projectId ? 'project' : 'personal', projectId });
        sinon.assert.calledOnceWithExactly(memoryAppService.createMemory, 'user-1', 'Use metric',
          destination === 'personal' ? PERSONAL_CONTEXT_SCOPE : scope, 'chat');
      });
    }
  }

  it('saves only the confirmed fact to Personal without changing the source scope or returning other facts', async () => {
    const context = personalContext();
    const resolve = sandbox.stub().resolves(context.contextScope);
    service = new MemoryToolService(logger, memoryAppService, memorySearchAppService, {
      resolve, forProject: async () => PERSONAL_CONTEXT_SCOPE,
    });
    memoryAppService.createMemory.resolves({ saveStatus: 'created', id: 'memory-1', userId: 'user-1', content: 'Prefer concise answers' });

    const result = await service.createUserMemory({ destination: 'personal', content: 'Prefer concise answers' }, 'user-1', undefined, context);

    expect(result).to.deep.equal({ message: "Memory created successfully", memoryId: 'memory-1', status: 'created', destination: 'personal', projectId: null });
    sinon.assert.calledOnceWithExactly(resolve, 'user-1', 'conversation-1', context.contextScope);
    sinon.assert.calledOnceWithExactly(memoryAppService.createMemory, 'user-1', 'Prefer concise answers', PERSONAL_CONTEXT_SCOPE, 'conversation-1', {runId:'run-1',invocationId:'call-1'});
    sinon.assert.callOrder(resolve, context.authorizeDispatch as sinon.SinonStub, memoryAppService.createMemory);
    expect(context.contextScope?.mode).to.equal('project-only');
    sinon.assert.notCalled(memorySearchAppService.search);
  });

  it('prepares the exact stored text before it is displayed and hashed for approval', async () => {
    const tool = new MemoryTool(service);
    const raw = { content: '  Cafe\u0301\r\nnotes  ' };

    expect(await tool.prepareArguments('create_memory', { ...raw, destination: 'personal' })).to.deep.equal({ content: 'Café\nnotes', destination: 'personal' });
    expect(await tool.prepareArguments('create_memory', raw)).to.equal(raw);
    await assert.rejects(tool.prepareArguments('create_memory', { destination: 'personal', content: ' ', projectId: 'other' }));
    await assert.rejects(tool.prepareArguments('create_memory', { destination: 'personal', content: ' ' }));
  });

  for (const missing of ['userId', 'runId', 'invocation', 'authorizeDispatch'] as const) {
    it(`rejects Personal writes without trusted ${missing}`, async () => {
      const context = { ...personalContext(), [missing]: undefined } as ToolExecutionContext;

      await assert.rejects(service.createUserMemory({ destination: 'personal', content: 'Private fact' }, 'user-1', undefined, context), {
        code: 'tool_approval_required',
      });

      sinon.assert.notCalled(memoryAppService.createMemory);
    });
  }

  it('requires confirmation when the conversation resolves to Project-only without a captured scope', async () => {
    const context = personalContext();
    const resolve = sandbox.stub().resolves(context.contextScope);
    service = new MemoryToolService(logger, memoryAppService, memorySearchAppService, {
      resolve, forProject: async () => PERSONAL_CONTEXT_SCOPE,
    });

    await assert.rejects(service.createUserMemory({ destination: 'personal', content: 'Private fact' },
      'user-1', 'conversation-1'), { code: 'tool_approval_required' });

    sinon.assert.calledOnceWithExactly(resolve, 'user-1', 'conversation-1', undefined);
    sinon.assert.notCalled(memoryAppService.createMemory);
  });

  it('rechecks source access and dispatch authority before writing', async () => {
    const context = personalContext();
    const resolve = sandbox.stub().rejects(new Error('Source scope changed'));
    service = new MemoryToolService(logger, memoryAppService, memorySearchAppService, {
      resolve, forProject: async () => PERSONAL_CONTEXT_SCOPE,
    });

    await assert.rejects(service.createUserMemory({ destination: 'personal', content: 'Private fact' }, 'user-1', undefined, context));
    sinon.assert.notCalled(context.authorizeDispatch as sinon.SinonStub);

    resolve.resolves(context.contextScope);
    (context.authorizeDispatch as sinon.SinonStub).rejects(new Error('Approval revoked'));

    await assert.rejects(service.createUserMemory({ destination: 'personal', content: 'Private fact' }, 'user-1', undefined, context));
    sinon.assert.notCalled(memoryAppService.createMemory);
  });

  it('does not write when cancellation arrives at dispatch', async () => {
    const controller = new AbortController();
    const context = { ...personalContext(), abortSignal: controller.signal, authorizeDispatch: async () => controller.abort() };

    await assert.rejects(service.createUserMemory({ destination: 'personal', content: 'Private fact' }, 'user-1', undefined, context), { name: 'AbortError' });
    sinon.assert.notCalled(memoryAppService.createMemory);
  });

  it("creates a memory through the user-scoped memory service", async () => {
    memoryAppService.createMemory.resolves({
      saveStatus: "already_saved",
      id: "memory-1",
      userId: "user-1",
      content: "Use PowerShell",
    });

    const result = await service.createUserMemory({ content: "Use PowerShell" }, "user-1");

    expect(result).to.deep.equal({ message: "Memory created successfully", memoryId: "memory-1", status: "already_saved", destination: "personal", projectId: null });
    sinon.assert.calledOnceWithExactly(memoryAppService.createMemory, "user-1", "Use PowerShell", PERSONAL_CONTEXT_SCOPE, undefined);
    expect(logger.info.args.flat().join(" ")).not.to.contain("Use PowerShell");
  });

  it("returns bounded user-scoped memory search results", async () => {
    const memories = [{ id: "memory-1", userId: "user-1", content: "Use PowerShell" }];
    memorySearchAppService.search.resolves({ memories, mode: "hybrid" });

    expect(await service.searchUserMemories({ query: "shell", maxResults: 3 }, "user-1")).to.deep.equal({
      memories: [{ id: "memory-1", content: "Use PowerShell" }],
      resultCount: 1,
    });
    sinon.assert.calledOnceWithExactly(
      memorySearchAppService.search,
      "user-1",
      { query: "shell", maxResults: 3, contextScope: PERSONAL_CONTEXT_SCOPE },
    );
  });

  it("updates the exact user-scoped memory selected by search", async () => {
    memoryAppService.updateMemory.resolves({
      id: "memory-1",
      userId: "user-1",
      content: "Use PowerShell 7",
    });

    expect(await service.updateUserMemory({
      memoryId: "memory-1",
      content: "Use PowerShell 7",
    }, "user-1")).to.deep.equal({ id: "memory-1", content: "Use PowerShell 7" });
    sinon.assert.calledOnceWithExactly(
      memoryAppService.updateMemory,
      "memory-1",
      "user-1",
      "Use PowerShell 7",
      PERSONAL_CONTEXT_SCOPE,
    );
  });

  it("deletes only the exact user-scoped memory ID", async () => {
    memoryAppService.deleteMemoryForUser.withArgs("memory-1", "user-1").resolves(true);

    expect(await service.deleteUserMemory({ memoryId: "memory-1" }, "user-1"))
      .to.equal("Memory deleted successfully");
    sinon.assert.calledOnceWithExactly(memoryAppService.deleteMemoryForUser, "memory-1", "user-1", PERSONAL_CONTEXT_SCOPE);
  });

  it("does not log memory or query text when adapters fail", async () => {
    memoryAppService.createMemory.rejects(new Error("database rejected Use PowerShell"));
    memorySearchAppService.search.rejects(new Error("provider rejected private search query"));

    await service.createUserMemory({ content: "Use PowerShell" }, "user-1");
    await service.searchUserMemories({ query: "private search query" }, "user-1");

    const logged = JSON.stringify(logger.error.args);
    expect(logged).not.to.contain("Use PowerShell");
    expect(logged).not.to.contain("private search query");
    expect(logged).to.contain("Error");
  });
});
