import { expect } from "chai";
import sinon from "sinon";
import { UserTTLCacheService } from "./UserTTLCacheService.js";
import { User } from "../../domain/models/User.js";
import { UserRepository } from "../../domain/ports/repositories/UserRepository.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { UserRepositoryImpl } from "../persistence/repositories/UserRepositoryImpl.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";

describe("UserTTLCacheService", () => {
  let userRepository: sinon.SinonStubbedInstance<UserRepository>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let service: UserTTLCacheService;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    userRepository = sandbox.createStubInstance(UserRepositoryImpl);
    loggerService = sandbox.createStubInstance(WinstonLoggerService);
    service = new UserTTLCacheService(userRepository, loggerService);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("setUser", () => {
    it("should set user in cache", async () => {
      const user: User = {
        id: "uuid-1",
        email: undefined,
        status: "active",
        name: "Test",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      await service.setUser("discord:123", user);
      expect(service["userCache"].get("discord:123")).to.equal(user);
    });
  });

  describe("getUser", () => {
    it("should return user from cache if present", async () => {
      const user: User = {
        id: "uuid-2",
        email: undefined,
        status: "active",
        name: "Cached",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      await service.setUser("discord:456", user);

      const result = await service.getUser("456");
      expect(result).to.equal(user);
      sinon.assert.calledWith(loggerService.info, sinon.match("found in cache"));
    });

    it("should fetch user from repository if not in cache", async () => {
      const user: User = {
        id: "uuid-3",
        email: undefined,
        status: "active",
        name: "DB",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      userRepository.resolveExternalUser.resolves(user);

      const result = await service.getUser("789");
      expect(result).to.equal(user);
      expect(service["userCache"].get("discord:789")).to.equal(user);
      sinon.assert.calledWith(loggerService.info, sinon.match("not found in cache"));
      sinon.assert.calledWith(loggerService.info, sinon.match("added to cache"));
    });

    it("should create and save user if not found in cache or DB", async () => {
      userRepository.resolveExternalUser.callsFake(async (_provider, _id, name) => ({
        id: "uuid-new",
        email: undefined,
        status: "active",
        name,
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: "user",
      } as User));

      const result = await service.getUser("999", "NewUser", "discord");
      expect(result.name).to.equal("NewUser");
      expect(result.status).to.equal("active");
      expect(result.role).to.equal("user");
      expect(service["userCache"].get("discord:999")).to.equal(result);

      sinon.assert.calledWith(loggerService.info, sinon.match("added to cache"));
      sinon.assert.calledOnce(userRepository.resolveExternalUser);
    });
  });
});
