import { personalContextScopes } from '../projects/PersonalContextScopes.test.fixture.js';
import { expect } from "chai";
import sinon from "sinon";
import { MemoryAppServiceImpl } from "./MemoryAppServiceImpl.js";
import { MemoryService } from "../../../domain/services/memory/MemoryService.js";
import { Memory } from "../../../domain/models/memories/Memory.js";
import { MemoryMapper } from "../../mappers/memories/MemoryMapper.js";
import { MemoryServiceImpl } from "../../../domain/services/memory/MemoryServiceImpl.js";
import { MemoryEmbeddingProjectionRepository } from "../../../domain/ports/repositories/knowledge/MemoryEmbeddingProjectionRepository.js";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { KnexMemoryEmbeddingProjectionRepository } from "../../../infrastructure/persistence/repositories/memory/KnexMemoryEmbeddingProjectionRepository.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { EmbeddingServiceImpl } from "../../../domain/services/memory/EmbeddingServiceImpl.js";
import { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import { KnexEmbeddingProjectionGenerationRepository } from "../../../infrastructure/persistence/repositories/memory/KnexEmbeddingProjectionGenerationRepository.js";
import { createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../domain/models/embeddings/EmbeddingProfile.js";

describe("MemoryAppServiceImpl", () => {
  let memoryServiceMock: sinon.SinonStubbedInstance<MemoryService>;
  let projectionRepository: sinon.SinonStubbedInstance<MemoryEmbeddingProjectionRepository>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let embeddingService: sinon.SinonStubbedInstance<EmbeddingService>;
  let generationRepository: sinon.SinonStubbedInstance<EmbeddingProjectionGenerationRepository>;
  let memoryAppService: MemoryAppServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    memoryServiceMock = sandbox.createStubInstance(MemoryServiceImpl);
    projectionRepository = sandbox.createStubInstance(KnexMemoryEmbeddingProjectionRepository);
    projectionRepository.ensureProjection.resolves();
    configService = sandbox.createStubInstance(ConfigService);
    loggerService = sandbox.createStubInstance(WinstonLoggerService);
    embeddingService = sandbox.createStubInstance(EmbeddingServiceImpl);
    generationRepository = sandbox.createStubInstance(KnexEmbeddingProjectionGenerationRepository);
    const space = createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE);
    const generation = {
      id: "10000000-0000-4000-8000-000000000001",
      feature: "memory" as const,
      scopeKey: "user1",
      profileId: space.id,
      embeddingSpaceKey: space.key,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
      status: "active" as const,
      requiredCount: 0,
      readyCount: 0,
      failedCount: 0,
      startedAt: new Date("2026-01-01T00:00:00Z"),
    };
    embeddingService.resolveSpace.resolves(space);
    generationRepository.ensureTarget.resolves({
      feature: "memory",
      scopeKey: "user1",
      desiredProfileId: space.id,
      activeGeneration: generation,
      buildingGeneration: null,
      previousGeneration: null,
    });
    generationRepository.getSpace.resolves(space);
    configService.getOptionalString.withArgs("memory.search.semantic.mode").returns("auto");
    configService.getOptionalString.withArgs("memory.search.semantic.model")
      .returns("openai/text-embedding-3-small");
    configService.getOptionalBoolean.withArgs("memory.indexing.enabled").returns(true);
    memoryAppService = new MemoryAppServiceImpl(memoryServiceMock,
      projectionRepository,
      configService,
      loggerService,
      embeddingService,
      generationRepository,
      personalContextScopes
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("createMemory", () => {
    it("should create a memory and return DTO", async () => {
      const memoryContent = "Test memory";
      const savedMemory: Memory = {
        id: "mem1",
        content: memoryContent,
        userId: "user1",
        createdAt: new Date(),
        updatedAt: new Date()
      };
      memoryServiceMock.createMemory.resolves({ ...savedMemory, saveStatus: "created" });

      const result = await memoryAppService.createMemory("user1", memoryContent);
      expect(result).to.deep.equal({ ...MemoryMapper.toDto(savedMemory), saveStatus: "created" });
      sinon.assert.calledOnceWithExactly(memoryServiceMock.createMemory, {
        userId: "user1",
        content: memoryContent,
        contextScope: undefined,
        sourceConversationId: undefined,
      });
      sinon.assert.calledOnceWithExactly(projectionRepository.ensureProjection, {
        memoryId: "mem1",
        userId: "user1",
        contentHash: sinon.match(/^[a-f0-9]{64}$/),
        generationId: "10000000-0000-4000-8000-000000000001",
        embeddingSpaceKey: sinon.match(/^es_/),
        model: "openai/text-embedding-3-small",
      });
    });

    it("does not schedule a projection when semantic search is disabled", async () => {
      configService.getOptionalString.withArgs("memory.search.semantic.mode").returns("disabled");
      memoryServiceMock.createMemory.resolves({
        saveStatus: "created",
        id: "mem1",
        content: "Test memory",
        userId: "user1",
      });

      await memoryAppService.createMemory("user1", "Test memory");

      sinon.assert.notCalled(projectionRepository.ensureProjection);
    });

    it("preserves canonical memory creation when projection scheduling fails", async () => {
      const savedMemory: Memory = {
        id: "mem1",
        content: "Test memory",
        userId: "user1",
      };
      memoryServiceMock.createMemory.resolves({ ...savedMemory, saveStatus: "created" });
      projectionRepository.ensureProjection.rejects(new Error("projection unavailable"));

      expect(await memoryAppService.createMemory("user1", "Test memory"))
        .to.deep.equal({ ...MemoryMapper.toDto(savedMemory), saveStatus: "created" });
      sinon.assert.calledWithExactly(
        loggerService.warn,
        "Memory was stored but its embedding projection could not be scheduled",
        {
          reason: "Error",
        },
      );
    });
  });

  describe("getUserMemories", () => {
    it("should get user memories and map to DTOs", async () => {
      const userId = "user1";
      const memories: Memory[] = [
        { id: "mem1", content: "Memory 1", userId },
        { id: "mem2", content: "Memory 2", userId }
      ];
      memoryServiceMock.getUserMemories.withArgs(userId).resolves(memories);

      const result = await memoryAppService.getUserMemories(userId);
      expect(result).to.deep.equal(memories.map(MemoryMapper.toDto));
      sinon.assert.calledOnceWithExactly(memoryServiceMock.getUserMemories, userId);
    });
  });

  describe("deleteMemoryForUser", () => {
    it("should delete a user-owned memory", async () => {
      const memoryId = "mem1";
      memoryServiceMock.deleteMemoryForUser.resolves(true);

      const deleted = await memoryAppService.deleteMemoryForUser(memoryId, "user1");
      expect(deleted).to.equal(true);
      sinon.assert.calledOnceWithExactly(memoryServiceMock.deleteMemoryForUser, memoryId, "user1", undefined);
    });
  });

  describe("management", () => {
    it("returns a cursor-bound page and schedules an updated projection", async () => {
      const first: Memory = {
        id: "mem1",
        userId: "user1",
        content: "Use PowerShell",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-02T00:00:00.000Z"),
      };
      memoryServiceMock.listMemories.resolves({ memories: [first], total: 2, hasMore: true });

      const page = await memoryAppService.listMemories("user1", { query: " shell ", limit: 500 });

      expect(page.memories).to.deep.equal([MemoryMapper.toDto(first)]);
      expect(page.total).to.equal(2);
      expect(page.nextCursor).to.be.a("string");
      sinon.assert.calledOnceWithExactly(memoryServiceMock.listMemories, {
        userId: "user1",
        projectId: undefined,
        query: "shell",
        limit: 100,
        cursor: undefined,
      });

      memoryServiceMock.updateMemory.resolves({ ...first, content: "Use PowerShell 7" });
      await memoryAppService.updateMemory("mem1", "user1", "Use PowerShell 7");
      sinon.assert.calledWithExactly(memoryServiceMock.updateMemory, {
        id: "mem1",
        userId: "user1",
        content: "Use PowerShell 7",
        contextScope: undefined,
      });
      sinon.assert.calledWithExactly(projectionRepository.ensureProjection, {
        memoryId: "mem1",
        userId: "user1",
        contentHash: sinon.match(/^[a-f0-9]{64}$/),
        generationId: "10000000-0000-4000-8000-000000000001",
        embeddingSpaceKey: sinon.match(/^es_/),
        model: "openai/text-embedding-3-small",
      });
    });

    it("preserves a successful canonical update when projection scheduling fails", async () => {
      const memory: Memory = { id: "mem1", userId: "user1", content: "Uses Windows" };
      memoryServiceMock.updateMemory.resolves(memory);
      projectionRepository.ensureProjection.rejects(new Error("projection unavailable"));

      expect(await memoryAppService.updateMemory("mem1", "user1", memory.content))
        .to.deep.equal(MemoryMapper.toDto(memory));
      sinon.assert.calledWithExactly(
        loggerService.warn,
        "Memory was stored but its embedding projection could not be scheduled",
        {
          reason: "Error",
        },
      );
    });

    it("clears only through the user-scoped service", async () => {
      memoryServiceMock.clearMemoriesForUser.withArgs("user1").resolves(3);

      expect(await memoryAppService.clearMemoriesForUser("user1")).to.equal(3);
      sinon.assert.calledOnceWithExactly(memoryServiceMock.clearMemoriesForUser, "user1", undefined, undefined);
    });
  });
});
