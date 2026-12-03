import { expect } from "chai";
import sinon from "sinon";
import { AllowedUserRepositoryImpl } from "./AllowedUserRepositoryImpl.js";
import { AllowedUserDao } from "../dao/AllowedUserDao.js";
import { AllowedUser } from "../../../domain/models/AllowedUser.js";
import { KnexAllowedUserDao } from "../dao/knex/KnexAllowedUserDao.js";

describe("AllowedUserRepositoryImpl", () => {
  let daoMock: sinon.SinonStubbedInstance<AllowedUserDao>;
  let repo: AllowedUserRepositoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    daoMock = sandbox.createStubInstance(KnexAllowedUserDao);
    repo = new AllowedUserRepositoryImpl(daoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("create", () => {
    it("should create an allowed user", async () => {
      const data = { email: "test@example.com", addedBy: "admin", addedAt: new Date() };
      const created: AllowedUser = { id: "1", ...data };
      daoMock.create.resolves(created);

      const result = await repo.create(data);
      expect(result).to.equal(created);
      sinon.assert.calledOnceWithExactly(daoMock.create, data);
    });
  });

  describe("findByEmail", () => {
    it("should find allowed user by email", async () => {
      const user: AllowedUser = { id: "2", email: "find@example.com", addedBy: "admin", addedAt: new Date() };
      daoMock.findByEmail.resolves(user);

      const result = await repo.findByEmail("find@example.com");
      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(daoMock.findByEmail, "find@example.com");
    });

    it("should return null if allowed user not found by email", async () => {
      daoMock.findByEmail.resolves(null);

      const result = await repo.findByEmail("notfound@example.com");
      expect(result).to.be.null;
      sinon.assert.calledOnceWithExactly(daoMock.findByEmail, "notfound@example.com");
    });
  });

  describe("findAll", () => {
    it("should find all allowed users", async () => {
      const users: AllowedUser[] = [
        { id: "a", email: "a@example.com", addedBy: "admin", addedAt: new Date() },
        { id: "b", email: "b@example.com", addedBy: "admin", addedAt: new Date() }
      ];
      daoMock.findAll.resolves(users);

      const result = await repo.findAll();
      expect(result).to.equal(users);
      sinon.assert.calledOnce(daoMock.findAll);
    });
  });

  describe("deleteByEmail", () => {
    it("should delete allowed user by email", async () => {
      daoMock.deleteByEmail.resolves();

      await repo.deleteByEmail("delete@example.com");
      sinon.assert.calledOnceWithExactly(daoMock.deleteByEmail, "delete@example.com");
    });
  });
});