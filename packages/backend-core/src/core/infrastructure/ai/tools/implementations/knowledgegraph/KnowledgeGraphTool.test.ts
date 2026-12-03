import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { KnowledgeGraphTool } from "./KnowledgeGraphTool.js";
import { KnowledgeGraphToolService } from "./KnowledgeGraphToolService.js";
import { ContextScopeResolverImpl } from '../../../../../application/services/projects/ContextScopeResolverImpl.js';
import { Neo4jService } from '../../../graphs/neo4j/Neo4jService.js';
import { ToolRegistry } from '../../registry/ToolRegistry.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../../domain/models/projects/ContextScope.js';

describe("KnowledgeGraphTool", () => {
  const sandbox = sinon.createSandbox();
  let service: sinon.SinonStubbedInstance<KnowledgeGraphToolService>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let tool: KnowledgeGraphTool;

  const setEnabled = (enabled: boolean | undefined) => {
    config.getOptionalBoolean.withArgs("knowledgeGraph.enabled").returns(enabled);
  };

  const captureRejection = async (operation: Promise<unknown>): Promise<unknown> => {
    try {
      await operation;
    } catch (error) {
      return error;
    }

    return undefined;
  };

  beforeEach(() => {
    service = sandbox.createStubInstance(KnowledgeGraphToolService);
    config = sandbox.createStubInstance(ConfigService);
    tool = new KnowledgeGraphTool(service, config);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('blocks graph discovery and direct execution in Project-only context while preserving ordinary access', async () => {
    setEnabled(true);
    const scopes = sandbox.createStubInstance(ContextScopeResolverImpl);
    const graph = sandbox.createStubInstance(Neo4jService);
    const strict = { version: 1, projectId: 'project-a', mode: 'project-only' } as const;
    scopes.resolve.resolves(strict);
    const guardedTool = new KnowledgeGraphTool(new KnowledgeGraphToolService(graph, scopes), config);
    const registry = new ToolRegistry(config, [guardedTool], scopes);

    expect(await registry.resolveForUser('owner', undefined, 'chat', strict)).to.deep.equal([]);
    for (const name of ['store_user_fact', 'get_user_facts']) {
      const failure = await captureRejection(guardedTool.handle(name,
        { predicate: 'likes', object: 'blue', objectLabel: 'Color' }, 'owner', 'chat'));
      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.include('project-only');
    }
    sinon.assert.notCalled(graph.storeFact);
    sinon.assert.notCalled(graph.queryFacts);

    scopes.resolve.resolves(PERSONAL_CONTEXT_SCOPE);
    graph.queryFacts.resolves([]);
    expect(await registry.resolveForUser('owner', undefined, 'chat')).to.have.length(2);
    expect(await guardedTool.handle('get_user_facts', {}, 'owner', 'chat')).to.deep.equal([]);
    sinon.assert.calledOnceWithExactly(graph.queryFacts, 'owner');
  });

  for (const [label, enabled] of [["disabled", false], ["not configured", undefined]] as const) {
    describe(`when the knowledge graph is ${label}`, () => {
      beforeEach(() => setEnabled(enabled));

      it("does not offer its functions to models", () => {
        expect(tool.getSchemas()).to.deep.equal([]);
      });

      for (const functionName of ["store_user_fact", "get_user_facts"]) {
        it(`rejects a ${functionName} call without reaching the graph`, async () => {
          const failure = await captureRejection(tool.handle(functionName, {}, "user-1"));

          expect(failure).to.be.instanceOf(Error);
          expect((failure as Error).message).to.include("is not supported");
          sinon.assert.notCalled(service.storeUserFact);
          sinon.assert.notCalled(service.getUserFacts);
        });
      }
    });
  }

  describe("when the knowledge graph is enabled", () => {
    beforeEach(() => setEnabled(true));

    it("offers both functions to models", () => {
      expect(tool.getSchemas().map(schema => schema.name)).to.have.members(["store_user_fact", "get_user_facts"]);
    });

    it("stores a fact for the calling user", async () => {
      const fact = { predicate: "likes", object: "R&B", objectLabel: "Genre" };
      service.storeUserFact.resolves("Fact stored successfully");

      const result = await tool.handle("store_user_fact", fact, "user-1");

      expect(result).to.equal("Fact stored successfully");
      sinon.assert.calledOnceWithExactly(service.storeUserFact, "user-1", fact, undefined, undefined);
    });

    it("reads facts for the calling user", async () => {
      const facts = [{ predicate: "LIKES", object: "R&B", objectLabel: "Genre" }];
      service.getUserFacts.resolves(facts);

      const result = await tool.handle("get_user_facts", {}, "user-1");

      expect(result).to.equal(facts);
      sinon.assert.calledOnceWithExactly(service.getUserFacts, "user-1", undefined, undefined);
    });
  });
});
