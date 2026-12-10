import { expect } from "chai";
import sinon from "sinon";
import { MemoryServiceImpl } from "./MemoryServiceImpl.js";
import { MemoryRepository } from "../../ports/repositories/knowledge/MemoryRepository.js";
import { Memory } from "../../models/memories/Memory.js";
import { MemoryRepositoryImpl } from "../../../infrastructure/persistence/repositories/memory/MemoryRepositoryImpl.js";

describe("MemoryServiceImpl", () => {
  let memoryRepositoryMock: sinon.SinonStubbedInstance<MemoryRepository>;
  let memoryService: MemoryServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    memoryRepositoryMock = sandbox.createStubInstance(MemoryRepositoryImpl);
    memoryService = new MemoryServiceImpl(memoryRepositoryMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("createMemory", () => {
    it("should create a memory", async () => {
      const input = { userId: "user1", content: "  Test memory  " };
      const savedMemory = {
        saveStatus: "created" as const,
        id: "mem1",
        content: "Test memory",
        userId: "user1",
        createdAt: new Date(),
        updatedAt: new Date()
      };
      memoryRepositoryMock.saveMemory.resolves(savedMemory);

      const result = await memoryService.createMemory(input);
      expect(result).to.equal(savedMemory);
      sinon.assert.calledOnceWithExactly(memoryRepositoryMock.saveMemory, {
        userId: "user1",
        content: "Test memory",
      });
    });

    it("should reject blank and oversized memories", async () => {
      await expect(memoryService.createMemory({ userId: "user1", content: "   " }))
        .to.be.rejectedWith("Memory content cannot be blank");
      await expect(memoryService.createMemory({ userId: "user1", content: "x".repeat(4_097) }))
        .to.be.rejectedWith("Memory content cannot exceed 4096 characters");
      sinon.assert.notCalled(memoryRepositoryMock.saveMemory);
    });
  });

  describe("getUserMemories", () => {
    it("should get user memories", async () => {
      const userId = "user1";
      const memories: Memory[] = [
        { id: "mem1", content: "Memory 1", userId },
        { id: "mem2", content: "Memory 2", userId }
      ];
      memoryRepositoryMock.getMemories.resolves(memories);

      const result = await memoryService.getUserMemories(userId);
      expect(result).to.equal(memories);
      sinon.assert.calledOnceWithExactly(memoryRepositoryMock.getMemories, userId, undefined);
    });
  });

  describe("deleteMemoryForUser", () => {
    it("should delete only a user-owned memory", async () => {
      const memoryId = "mem1";
      memoryRepositoryMock.deleteMemoryForUser.resolves(true);

      const deleted = await memoryService.deleteMemoryForUser(memoryId, "user1");
      expect(deleted).to.equal(true);
      sinon.assert.calledOnceWithExactly(memoryRepositoryMock.deleteMemoryForUser, memoryId, "user1", undefined);
    });
  });
});
