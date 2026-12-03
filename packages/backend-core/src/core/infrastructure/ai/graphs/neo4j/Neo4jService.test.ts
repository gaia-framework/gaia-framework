import { expect } from "chai";
import neo4j from "neo4j-driver";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { WinstonLoggerService } from "../../../services/logging/WinstonLoggerService.js";
import { Neo4jService } from "./Neo4jService.js";

describe("Neo4jService", () => {
  const sandbox = sinon.createSandbox();
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let driverFactory: sinon.SinonStub;
  let session: { run: sinon.SinonStub; close: sinon.SinonStub };
  let service: Neo4jService;

  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs("knowledgeGraph.neo4j.uri").returns("neo4j://graph.example.test");
    config.getString.withArgs("knowledgeGraph.neo4j.username").returns("graph-user");
    config.getString.withArgs("knowledgeGraph.neo4j.password").returns("graph-password");

    session = {
      run: sandbox.stub().resolves({ records: [] }),
      close: sandbox.stub().resolves(),
    };
    driverFactory = sandbox.stub(neo4j, "driver").returns({
      session: sandbox.stub().returns(session),
    } as unknown as neo4j.Driver);

    service = new Neo4jService(sandbox.createStubInstance(WinstonLoggerService), config);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("reads no Neo4j settings and creates no driver until it is used", () => {
    sinon.assert.notCalled(config.getString);
    sinon.assert.notCalled(driverFactory);
  });

  it("creates the driver from configuration on first use", async () => {
    await service.queryFacts("user-1");

    sinon.assert.calledOnce(driverFactory);
    expect(driverFactory.firstCall.args[0]).to.equal("neo4j://graph.example.test");
    sinon.assert.calledOnce(session.close);
  });

  it("reuses one driver across calls", async () => {
    await service.queryFacts("user-1");
    await service.getUniqueRelationshipTypes("user-1");
    await service.ensureConstraints();

    sinon.assert.calledOnce(driverFactory);
  });
});
