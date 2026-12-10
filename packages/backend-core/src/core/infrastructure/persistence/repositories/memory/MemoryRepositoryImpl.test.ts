import { expect } from "chai";
import sinon from "sinon";
import { MemoryDao } from "../../dao/MemoryDao.js";
import { MemoryRepositoryImpl } from "./MemoryRepositoryImpl.js";
import { MemoryRepository } from "../../../../domain/ports/repositories/index.js";
import { KnexMemoryDao } from "../../dao/knex/KnexMemoryDao.js";
import { computeMemoryContentHash } from "../../../../domain/services/memory/MemoryPolicy.js";

describe('MemoryRepositoryImpl', () => {
  let memoryDaoMock: sinon.SinonStubbedInstance<MemoryDao>;
  let memoryRepository: MemoryRepository;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    memoryDaoMock = sandbox.createStubInstance(KnexMemoryDao);
    memoryRepository = new MemoryRepositoryImpl(memoryDaoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('saveMemory', () => {
    it('should forward the call to MemoryDao.saveMemory', async () => {
      const input = {
        userId: 'user1',
        content: 'Test memory',
      };
      const memory = {
        saveStatus: "created" as const,
        id: '1',
        content: 'Test memory',
        userId: 'user1',
      };
      memoryDaoMock.saveMemory.resolves(memory);

      const result = await memoryRepository.saveMemory(input);
      sinon.assert.calledOnceWithExactly(memoryDaoMock.saveMemory, {
        ...input,
        contentHash: computeMemoryContentHash(input.content),
      });
      expect(result).to.equal(memory);
    });
  });

  describe('getMemories', () => {
    it('should retrieve memories by userId', async () => {
      const userId = 'user2';
      const memories = [
        {
          id: '1',
          content: 'Test memory',
          userId
        }
      ];
      memoryDaoMock.getMemoriesByUserId.resolves(memories);
      const result = await memoryRepository.getMemories(userId);
      sinon.assert.calledOnceWithExactly(memoryDaoMock.getMemoriesByUserId, userId, undefined);
      expect(result).to.equal(memories);
    });
  });

  describe('deleteMemoryForUser', () => {
    it('should delete a memory by id and owner', async () => {
      const memoryId = '1';
      memoryDaoMock.deleteMemoryForUser.resolves(true);
      const deleted = await memoryRepository.deleteMemoryForUser(memoryId, 'user1');
      expect(deleted).to.equal(true);
      sinon.assert.calledOnceWithExactly(memoryDaoMock.deleteMemoryForUser, memoryId, 'user1', undefined);
    });
  });
});
