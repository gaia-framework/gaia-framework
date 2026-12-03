import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from "sinon";
import bcrypt from "bcrypt";
import { ApiKeyAppServiceImpl } from "./ApiKeyAppServiceImpl.js";
import { ApiKeyRepository } from "../../../domain/ports/repositories/ApiKeyRepository.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { ApiKey } from "../../../domain/models/ApiKey.js";
import { ApiKeyRepositoryImpl } from "../../../infrastructure/persistence/repositories/ApiKeyRepositoryImpl.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { ApiKeyLastUsedThrottleCache } from "../../cache/ApiKeyLastUsedThrottleCache.js";
import { ApiKeyLastUsedThrottleInMemory } from "../../../infrastructure/cache/ApiKeyLastUsedThrottleInMemory.js";

chai.use(chaiAsPromised);

describe("ApiKeyAppServiceImpl", () => {
  let repoMock: sinon.SinonStubbedInstance<ApiKeyRepository>;
  let loggerMock: sinon.SinonStubbedInstance<LoggerService>;
  let apiKeyLastUsedThrottleCache: sinon.SinonStubbedInstance<ApiKeyLastUsedThrottleCache>;
  let service: ApiKeyAppServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repoMock = sandbox.createStubInstance(ApiKeyRepositoryImpl);
    loggerMock = sandbox.createStubInstance(WinstonLoggerService);
    apiKeyLastUsedThrottleCache = sandbox.createStubInstance<ApiKeyLastUsedThrottleCache>(ApiKeyLastUsedThrottleInMemory);
    service = new ApiKeyAppServiceImpl(repoMock, loggerMock, apiKeyLastUsedThrottleCache);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("createApiKey", () => {
    it("should create an API key and return the raw secret", async () => {
      repoMock.create.resolves();
      sandbox.stub(bcrypt, "hash").resolves("hashed-secret");
      const result = await service.createApiKey({
        userId: "u1",
        name: "Key1",
        createdBy: "admin"
      });
      expect(result.secret).to.match(/^sk-gaia-[0-9a-f-]+\.[0-9a-f]{64}$/);
      sinon.assert.calledOnce(repoMock.create);
    });
  });

  describe("listAllApiKeys", () => {
    it("should list all API keys", async () => {
      const keys: ApiKey[] = [
        {
          id: "k1",
          userId: "u1",
          name: "Key1",
          hashedSecret: "hashed",
          createdAt: new Date(),
          lastUsedAt: new Date(),
          revokedAt: undefined,
          createdBy: "admin",
          authorizationMode: 'full',
          capabilities: [],
        }
      ];
      repoMock.findAll.resolves(keys);

      const result = await service.listAllApiKeys();
      expect(result).to.deep.equal([
        {
          id: "k1",
          name: "Key1",
          userId: "u1",
          createdAt: keys[0].createdAt,
          lastUsedAt: keys[0].lastUsedAt,
          revokedAt: undefined,
          createdBy: "admin",
          authorizationMode: 'full',
          capabilities: [],
        }
      ]);
      sinon.assert.calledOnce(repoMock.findAll);
    });
  });

  describe("listApiKeys", () => {
    it("should list API keys by userId", async () => {
      const keys: ApiKey[] = [
        {
          id: "k2",
          userId: "u2",
          name: "Key2",
          hashedSecret: "hashed2",
          createdAt: new Date(),
          lastUsedAt: undefined,
          revokedAt: undefined,
          createdBy: "admin",
          authorizationMode: 'full',
          capabilities: [],
        }
      ];
      repoMock.findByUserId.resolves(keys);

      const result = await service.listApiKeys("u2");
      expect(result).to.deep.equal([
        {
          id: "k2",
          name: "Key2",
          userId: "u2",
          createdAt: keys[0].createdAt,
          lastUsedAt: undefined,
          revokedAt: undefined,
          createdBy: "admin",
          authorizationMode: 'full',
          capabilities: [],
        }
      ]);
      sinon.assert.calledOnceWithExactly(repoMock.findByUserId, "u2");
    });
  });

  describe("revokeApiKey", () => {
    it("should revoke an API key if authorized", async () => {
      const key: ApiKey = {
        id: "k3",
        userId: "u3",
        name: "Key3",
        hashedSecret: "hashed3",
        createdAt: new Date()
      };
      repoMock.findById.resolves(key);
      repoMock.revoke.resolves();

      await service.revokeApiKey("u3", "k3");
      sinon.assert.calledOnceWithExactly(repoMock.revoke, "k3");
    });

    it("should throw if API key not found when revoking", async () => {
      repoMock.findById.resolves(undefined);
      await expect(service.revokeApiKey("u4", "badkey")).to.be.rejectedWith("API key not found");
    });

    it("should throw if not authorized to revoke key", async () => {
      const key: ApiKey = {
        id: "k5",
        userId: "u5",
        name: "Key5",
        hashedSecret: "hashed5",
        createdAt: new Date()
      };
      repoMock.findById.resolves(key);
      await expect(service.revokeApiKey("otheruser", "k5")).to.be.rejectedWith("Not authorized to revoke this key");
    });
  });

  describe("findByRawSecret", () => {
    it('loads a structured key by id before constant-time secret verification', async () => {
      const id = '123e4567-e89b-42d3-a456-426614174000';
      const raw = `sk-gaia-${id}.${'a'.repeat(64)}`;
      const key: ApiKey = {
        id, userId: 'u-structured', name: 'structured', hashedSecret: 'hash', createdAt: new Date(),
        authorizationMode: 'scoped', capabilities: ['bot:exchange-external-user'],
      };
      repoMock.findById.resolves(key);
      sandbox.stub(bcrypt, 'compare').resolves(true);

      expect(await service.findByRawSecret(raw)).to.equal(key);
      sinon.assert.calledOnceWithExactly(repoMock.findById, id);
      sinon.assert.notCalled(repoMock.findAll);
    });

    it('rejects revoked structured keys before secret verification', async () => {
      const id = '123e4567-e89b-42d3-a456-426614174000';
      const raw = `sk-gaia-${id}.${'a'.repeat(64)}`;
      repoMock.findById.resolves({
        id, userId: 'u-structured', name: 'revoked', hashedSecret: 'hash', createdAt: new Date(), revokedAt: new Date(),
      });
      const compare = sandbox.stub(bcrypt, 'compare');

      expect(await service.findByRawSecret(raw)).to.be.null;
      sinon.assert.notCalled(compare);
    });

    it("should find API key by raw secret", async () => {
      const key: ApiKey = {
        id: "k6",
        userId: "u6",
        name: "Key6",
        hashedSecret: "hashed6",
        createdAt: new Date()
      };
      repoMock.findAll.resolves([key]);
      sandbox.stub(bcrypt, "compare").resolves(true);

      const result = await service.findByRawSecret("rawsecret");
      expect(result).to.equal(key);
      sinon.assert.calledOnce(repoMock.findAll);
    });

    it("should return null if no API key matches raw secret", async () => {
      const key: ApiKey = {
        id: "k7",
        userId: "u7",
        name: "Key7",
        hashedSecret: "hashed7",
        createdAt: new Date()
      };
      repoMock.findAll.resolves([key]);
      sandbox.stub(bcrypt, "compare").resolves(false);

      const result = await service.findByRawSecret("wrongsecret");
      expect(result).to.be.null;
    });
  });

  describe("updateLastUsedAt", () => {
    it("should update lastUsedAt and mark the throttle cache", async () => {
      apiKeyLastUsedThrottleCache.wasRecentlyUpdated.resolves(false);

      const apiKey: ApiKey = {
        id: "k8",
        userId: "u8",
        name: "Key8",
        hashedSecret: "hashed8",
        createdAt: new Date()
      };
      repoMock.findById.resolves(apiKey);
      repoMock.touchLastUsedAt.resolves(true);

      await service.updateLastUsedAt("k8");
      sinon.assert.calledOnce(repoMock.touchLastUsedAt);
      sinon.assert.calledOnceWithExactly(apiKeyLastUsedThrottleCache.wasRecentlyUpdated, "k8");
      sinon.assert.calledOnceWithExactly(apiKeyLastUsedThrottleCache.markUpdated, "k8", 3600);
    });

    it("should update lastUsedAt when using the in-memory throttle cache", async () => {
      const apiKey: ApiKey = {
        id: "k9",
        userId: "u9",
        name: "Key9",
        hashedSecret: "hashed9",
        createdAt: new Date()
      };
      repoMock.findById.resolves(apiKey);
      repoMock.touchLastUsedAt.resolves(true);
      apiKeyLastUsedThrottleCache.wasRecentlyUpdated.resolves(false);

      await service.updateLastUsedAt("k9");
      sinon.assert.calledOnce(repoMock.touchLastUsedAt);
      sinon.assert.calledOnceWithExactly(apiKeyLastUsedThrottleCache.markUpdated, "k9", 3600);
    });

    it("should skip the database update when the API key was updated recently", async () => {
      apiKeyLastUsedThrottleCache.wasRecentlyUpdated.resolves(true);

      await service.updateLastUsedAt("k10");

      sinon.assert.notCalled(repoMock.findById);
      sinon.assert.notCalled(repoMock.update);
      sinon.assert.notCalled(repoMock.touchLastUsedAt);
      sinon.assert.notCalled(apiKeyLastUsedThrottleCache.markUpdated);
    });

    it("should throw if API key not found when updating lastUsedAt", async () => {
      repoMock.findById.resolves(undefined);
      await expect(service["persistLastUsedAt"]("badid")).to.be.rejectedWith("API key not found");
    });
  });
});
