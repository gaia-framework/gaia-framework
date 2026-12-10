import { personalContextScopes } from '../../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { MemoriesController } from "./MemoriesController.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { MemoryAppService } from "../../../../../application/services/memory/MemoryAppService.js";
import { MemoryDto } from "../../../../../application/dtos/memories/responses/MemoryDto.js";
import { ZodError } from "zod";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { MemoryAppServiceImpl } from "../../../../../application/services/memory/MemoryAppServiceImpl.js";
import {
  DuplicateMemoryError,
  InvalidMemoryCursorError,
  MemoryNotFoundError,
} from "../../../../../domain/errors/MemoryManagementErrors.js";

describe("MemoriesController", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let memoryAppServiceStub: sinon.SinonStubbedInstance<MemoryAppService>;
  let controller: MemoriesController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    memoryAppServiceStub = sandbox.createStubInstance<MemoryAppService>(MemoryAppServiceImpl);

    controller = new MemoriesController(memoryAppServiceStub,
      loggerServiceStub,
      personalContextScopes);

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

  describe("createMemory", () => {
    it("should return 401 if userId is missing", async () => {
      req.body = { memory: "my memory" };
      req.userId = undefined;

      await controller.createMemory(req as any, res as any);

      expect(res.statusCode).to.equal(401);
      sinon.assert.notCalled(memoryAppServiceStub.createMemory);
    });

    it("should return 400 if validation fails", async () => {
      req.body = {}; // missing memory
      req.userId = "user1";
      await controller.createMemory(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.instanceOf(ZodError);
    });

    it("should create memory and return success message", async () => {
      req.body = { memory: "my memory" };
      req.userId = "user1";
      memoryAppServiceStub.createMemory.resolves({ saveStatus: "created", id: "id1", userId: "user1", content: "my memory" });

      await controller.createMemory(req as any, res as any);

      expect(memoryAppServiceStub.createMemory.calledOnceWith("user1", "my memory")).to.equal(true);
      expect(res._getJSON.message).to.equal("Memory created");
    });

    it("should handle errors and log them", async () => {
      req.body = { memory: "my memory" };
      req.userId = "user1";
      memoryAppServiceStub.createMemory.rejects(new Error("fail"));

      await controller.createMemory(req as any, res as any);

      expect(loggerServiceStub.error.calledWithMatch("Error creating memory:")).to.equal(true);
      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.equal("An error occurred while creating memory");
    });
  });

  describe("getMemories", () => {
    it("should return 401 if userId is missing", async () => {
      req.userId = undefined;
      await controller.getMemories(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal("Unauthorized: Missing userId");
    });

    it("should return user memories", async () => {
      req.userId = "user1";
      const memories: MemoryDto[] = [
        { id: "id1", content: "memory1", userId: "user1", createdAt: new Date(), updatedAt: new Date() }
      ];
      memoryAppServiceStub.getUserMemories.resolves(memories);

      await controller.getMemories(req as any, res as any);

      expect(memoryAppServiceStub.getUserMemories.calledOnceWith("user1")).to.equal(true);
      expect(res._getJSON.memories).to.deep.equal(memories);
    });

    it("should handle errors and log them", async () => {
      req.userId = "user1";
      memoryAppServiceStub.getUserMemories.rejects(new Error("fail"));

      await controller.getMemories(req as any, res as any);

      expect(loggerServiceStub.error.calledWithMatch("Error getting memories:")).to.equal(true);
      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.equal("An error occurred while getting memories");
    });

    it("returns a paginated management page when query parameters are present", async () => {
      req.userId = "user1";
      req.query = { query: "shell", limit: "20" };
      memoryAppServiceStub.listMemories.resolves({ memories: [], total: 0 });

      await controller.getMemories(req as any, res as any);

      sinon.assert.calledOnceWithExactly(memoryAppServiceStub.listMemories, "user1", {
        query: "shell",
        limit: 20,
      });
      expect(res._getJSON).to.deep.equal({ memories: [], total: 0 });
      sinon.assert.notCalled(memoryAppServiceStub.getUserMemories);
    });

    it("rejects management queries containing unsupported control characters", async () => {
      req.userId = "user1";
      req.query = { query: "shell\u0000history" };

      await controller.getMemories(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      sinon.assert.notCalled(memoryAppServiceStub.listMemories);
      sinon.assert.notCalled(memoryAppServiceStub.getUserMemories);
    });

    it("returns 400 for a cursor that does not match its filter", async () => {
      req.userId = "user1";
      req.query = { limit: "20", cursor: "invalid" };
      memoryAppServiceStub.listMemories.rejects(new InvalidMemoryCursorError());

      await controller.getMemories(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.code).to.equal("INVALID_MEMORY_CURSOR");
    });
  });

  describe("updateMemory", () => {
    it("updates an exact user-owned memory", async () => {
      req.userId = "user1";
      req.params = { memoryId: "id1" };
      req.body = { memory: "Use PowerShell 7" };
      const memory = { id: "id1", userId: "user1", content: "Use PowerShell 7" };
      memoryAppServiceStub.updateMemory.resolves(memory);

      await controller.updateMemory(req as any, res as any);

      sinon.assert.calledOnceWithExactly(
        memoryAppServiceStub.updateMemory,
        "id1",
        "user1",
        "Use PowerShell 7",
      );
      expect(res._getJSON).to.deep.equal({ memory });
    });

    it("maps missing and foreign memories to 404", async () => {
      req.userId = "user1";
      req.params = { memoryId: "id1" };
      req.body = { memory: "Use PowerShell 7" };
      memoryAppServiceStub.updateMemory.rejects(new MemoryNotFoundError());

      await controller.updateMemory(req as any, res as any);

      expect(res.statusCode).to.equal(404);
      expect(res._getJSON.code).to.equal("MEMORY_NOT_FOUND");
    });

    it("maps duplicate content to 409", async () => {
      req.userId = "user1";
      req.params = { memoryId: "id1" };
      req.body = { memory: "Uses Windows" };
      memoryAppServiceStub.updateMemory.rejects(new DuplicateMemoryError());

      await controller.updateMemory(req as any, res as any);

      expect(res.statusCode).to.equal(409);
      expect(res._getJSON.code).to.equal("DUPLICATE_MEMORY");
    });
  });

  describe("deleteMemory", () => {
    it("should return 400 if memoryId is missing", async () => {
      req.params = {};
      req.userId = "user1";
      await controller.deleteMemory(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.equal("Memory ID is required");
    });

    it("should return 401 if userId is missing", async () => {
      req.params = { memoryId: "id1" };
      req.userId = undefined;
      await controller.deleteMemory(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal("Unauthorized: Missing userId");
    });

    it("should return 404 if memory not found or unauthorized", async () => {
      req.params = { memoryId: "id1" };
      req.userId = "user1";
      memoryAppServiceStub.deleteMemoryForUser.resolves(false);
      await controller.deleteMemory(req as any, res as any);
      expect(res.statusCode).to.equal(404);
      expect(res._getJSON.error).to.equal("Memory not found or unauthorized");
      sinon.assert.calledOnceWithExactly(memoryAppServiceStub.deleteMemoryForUser, "id1", "user1");
    });

    it("should delete memory and return success message", async () => {
      req.params = { memoryId: "id1" };
      req.userId = "user1";
      memoryAppServiceStub.deleteMemoryForUser.resolves(true);

      await controller.deleteMemory(req as any, res as any);

      expect(memoryAppServiceStub.deleteMemoryForUser.calledOnceWith("id1", "user1")).to.equal(true);
      expect(res._getJSON.message).to.equal("Memory deleted");
    });

    it("should handle other errors and log them", async () => {
      req.params = { memoryId: "id1" };
      req.userId = "user1";
      memoryAppServiceStub.deleteMemoryForUser.rejects(new Error("fail"));

      await controller.deleteMemory(req as any, res as any);

      expect(loggerServiceStub.error.calledWithMatch("Error deleting memory:")).to.equal(true);
      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.equal("An error occurred while deleting memory");
    });
  });

  describe("clearMemories", () => {
    it("clears only the authenticated user's memories", async () => {
      req.userId = "user1";
      memoryAppServiceStub.clearMemoriesForUser.withArgs("user1").resolves(4);

      await controller.clearMemories(req as any, res as any);

      expect(res._getJSON).to.deep.equal({ deletedCount: 4 });
      sinon.assert.calledOnceWithExactly(memoryAppServiceStub.clearMemoriesForUser, "user1", undefined, undefined);
    });
  });
});
