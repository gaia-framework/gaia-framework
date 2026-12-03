import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { ToolsController } from "./ToolsController.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ToolRegistry } from "../../../../ai/tools/registry/ToolRegistry.js";
import { SupportedTool } from "../../../../../domain/models/tools/SupportedTool.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";

describe("ToolsController", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let toolRegistryStub: sinon.SinonStubbedInstance<ToolRegistry>;
  let controller: ToolsController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    toolRegistryStub = sandbox.createStubInstance<ToolRegistry>(ToolRegistry);

    controller = new ToolsController(
      loggerServiceStub,
      toolRegistryStub,
    );

    req = nodeMocksHttp.createRequest();
    res = nodeMocksHttp.createResponse();
    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("list", () => {
    it("should return a list of tools and totalResults", async () => {
      const gaiaTools: SupportedTool[] = [
        {
          id: "tool1",
          description: "desc1",
          provider: "gaia-framework",
          functions: [
            { name: "tool1", description: "desc1" }
          ]
        },
        {
          id: "tool2",
          description: "desc2",
          provider: "gaia-framework",
          functions: [
            { name: "tool2", description: "desc2" }
          ]
        }
      ];
      toolRegistryStub.getAllSupportedTools.returns(gaiaTools);

      // Patch retrieveLLMProviderTools to return a known value
      const providerTools: SupportedTool[] = [
        {
          id: "external1",
          description: "extdesc1",
          provider: "openai",
          functions: [
            { name: "external1", description: "extdesc1" }
          ]
        }
      ];
      sinon.stub(controller as any, "retrieveLLMProviderTools").returns(providerTools);

      await controller.list(req, res);

      expect(res.statusCode).to.equal(200);

      const expectedTools: Array<SupportedTool> = [
        {
          id: "tool1",
          description: "desc1",
          provider: "gaia-framework",
          functions: [
            { name: "tool1", description: "desc1" }
          ]
        },
        {
          id: "tool2",
          description: "desc2",
          provider: "gaia-framework",
          functions: [
            { name: "tool2", description: "desc2" }
          ]
        },
        {
          id: "external1",
          description: "extdesc1",
          provider: "openai",
          functions: [
            { name: "external1", description: "extdesc1" }
          ]
        }
      ];

      expect(res._getJSON.tools).to.deep.include.members(expectedTools);
      expect(res._getJSON.totalResults).to.equal(3);
    });

    it("should handle errors and log them", async () => {
      toolRegistryStub.getAllSupportedTools.throws(new Error("fail"));
      await controller.list(req, res);
      expect(loggerServiceStub.error.calledWithMatch("Error getting my tools:")).to.equal(true);
      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/An error occurred while getting my tools/);
    });
  });
});