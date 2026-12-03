import { expect } from "chai";
import sinon from "sinon";
import { UserRepositoryImpl } from "./UserRepositoryImpl.js";
import { UserDao } from "../dao/UserDao.js";
import { User } from "../../../domain/models/User.js";
import { KnexUserDao } from "../dao/knex/KnexUserDao.js";

describe("UserRepositoryImpl", () => {
  let daoMock: sinon.SinonStubbedInstance<UserDao>;
  let repo: UserRepositoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    daoMock = sandbox.createStubInstance(KnexUserDao);
    repo = new UserRepositoryImpl(daoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("findByEmail", () => {
    it("should find user by email", async () => {
      const user: User = {
        id: "u1",
        email: "test@example.com",
        status: "active",
        name: "Test User",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        createdBy: "admin",
        type: 'user'
      };
      daoMock.findByEmail.resolves(user);

      const result = await repo.findByEmail("test@example.com");

      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(daoMock.findByEmail, "test@example.com");
    });
  });

  describe("findByUserId", () => {
    it("should find user by userId", async () => {
      const user: User = {
        id: "u3",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      daoMock.findByUserId.resolves(user);

      const result = await repo.findByUserId("u3");

      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(daoMock.findByUserId, "u3");
    });
  });

  describe("findByRole", () => {
    it("should find users by role", async () => {
      const users: User[] = [
        {
          id: "u4",
          status: "active",
          createdAt: new Date(),
          updatedAt: new Date(),
          role: "admin",
          type: 'user'
        }
      ];
      daoMock.findByRole.resolves(users);

      const result = await repo.findByRole("admin");

      expect(result).to.equal(users);
      sinon.assert.calledOnceWithExactly(daoMock.findByRole, "admin");
    });
  });

  describe("save", () => {
    it("should save a user", async () => {
      const user: User = {
        id: "u5",
        status: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      daoMock.save.resolves();

      await repo.save(user);

      sinon.assert.calledOnceWithExactly(daoMock.save, user);
    });
  });

  describe("getUserCount", () => {
    it("should get user count", async () => {
      daoMock.getUserCount.resolves(42);

      const result = await repo.getUserCount();

      expect(result).to.equal(42);
      sinon.assert.calledOnce(daoMock.getUserCount);
    });
  });

  describe("getUsers", () => {
    it("should get users", async () => {
      const users: User[] = [
        {
          id: "u6",
          status: "confirmed",
          createdAt: new Date(),
          updatedAt: new Date(),
          role: "user",
          type: 'user'
        }
      ];
      daoMock.getUsers.resolves(users);

      const result = await repo.getUsers();

      expect(result).to.equal(users);
      sinon.assert.calledOnce(daoMock.getUsers);
    });
  });

  describe("getActiveBotServiceUserIds", () => {
    it("should get active Bot Service user IDs", async () => {
      daoMock.getActiveBotServiceUserIds.resolves(["service-1", "service-2"]);

      const result = await repo.getActiveBotServiceUserIds();

      expect(result).to.deep.equal(["service-1", "service-2"]);
      sinon.assert.calledOnce(daoMock.getActiveBotServiceUserIds);
    });
  });

  describe("deleteUser", () => {
    it("should delete user", async () => {
      daoMock.deleteUser.resolves();

      await repo.deleteUser("u7");

      sinon.assert.calledOnceWithExactly(daoMock.deleteUser, "u7");
    });
  });

  it('persists a failed deletion retry independently of the deletion schedule', async () => {
    const retryAt = new Date('2026-10-23T12:00:00Z');
    daoMock.deferUserDeletion.resolves();

    await repo.deferUserDeletion('user', retryAt);

    sinon.assert.calledOnceWithExactly(daoMock.deferUserDeletion, 'user', retryAt);
  });
});
