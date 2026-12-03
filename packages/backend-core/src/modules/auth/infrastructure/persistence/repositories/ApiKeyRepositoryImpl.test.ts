import { expect } from "chai";
import sinon from "sinon";
import { ApiKeyRepositoryImpl } from "./ApiKeyRepositoryImpl.js";
import { ApiKeyDao } from "../dao/ApiKeyDao.js";
import { ApiKey } from "../../../domain/models/ApiKey.js";
import { KnexApiKeyDao } from "../dao/knex/KnexApiKeyDao.js";

describe("ApiKeyRepositoryImpl", () => {
  let daoMock: sinon.SinonStubbedInstance<ApiKeyDao>;
  let repo: ApiKeyRepositoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    daoMock = sandbox.createStubInstance(KnexApiKeyDao);
    repo = new ApiKeyRepositoryImpl(daoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("create", () => {
    it("should create an API key", async () => {
      const data = {
        userId: "u1",
        name: "Key1",
        hashedSecret: "hashed",
        createdAt: new Date(),
        createdBy: "admin"
      };
      const created: ApiKey = { id: "k1", ...data };
      daoMock.create.resolves(created);

      const result = await repo.create(data);
      expect(result).to.equal(created);
      sinon.assert.calledOnceWithExactly(daoMock.create, data);
    });
  });

  describe("findById", () => {
    it("should find API key by id", async () => {
      const apiKey: ApiKey = {
        id: "k2",
        userId: "u2",
        name: "Key2",
        hashedSecret: "hashed2",
        createdAt: new Date()
      };
      daoMock.findById.resolves(apiKey);

      const result = await repo.findById("k2");
      expect(result).to.equal(apiKey);
      sinon.assert.calledOnceWithExactly(daoMock.findById, "k2");
    });

    it("should return null if API key not found by id", async () => {
      daoMock.findById.resolves(null);

      const result = await repo.findById("notfound");
      expect(result).to.be.null;
      sinon.assert.calledOnceWithExactly(daoMock.findById, "notfound");
    });
  });

  describe("findByUserId", () => {
    it("should find API keys by userId", async () => {
      const keys: ApiKey[] = [
        { id: "a", userId: "u3", name: "KeyA", hashedSecret: "hA", createdAt: new Date() },
        { id: "b", userId: "u3", name: "KeyB", hashedSecret: "hB", createdAt: new Date() }
      ];
      daoMock.findByUserId.resolves(keys);

      const result = await repo.findByUserId("u3");
      expect(result).to.equal(keys);
      sinon.assert.calledOnceWithExactly(daoMock.findByUserId, "u3");
    });
  });

  describe("findByHashedSecret", () => {
    it("should find API key by hashedSecret", async () => {
      const apiKey: ApiKey = {
        id: "k3",
        userId: "u4",
        name: "Key3",
        hashedSecret: "hashed3",
        createdAt: new Date()
      };
      daoMock.findByHashedSecret.resolves(apiKey);

      const result = await repo.findByHashedSecret("hashed3");
      expect(result).to.equal(apiKey);
      sinon.assert.calledOnceWithExactly(daoMock.findByHashedSecret, "hashed3");
    });

    it("should return null if API key not found by hashedSecret", async () => {
      daoMock.findByHashedSecret.resolves(null);

      const result = await repo.findByHashedSecret("notfound");
      expect(result).to.be.null;
      sinon.assert.calledOnceWithExactly(daoMock.findByHashedSecret, "notfound");
    });
  });

  describe("findAll", () => {
    it("should find all API keys", async () => {
      const keys: ApiKey[] = [
        { id: "a", userId: "u5", name: "KeyA", hashedSecret: "hA", createdAt: new Date() },
        { id: "b", userId: "u6", name: "KeyB", hashedSecret: "hB", createdAt: new Date() }
      ];
      daoMock.findAll.resolves(keys);

      const result = await repo.findAll();
      expect(result).to.equal(keys);
      sinon.assert.calledOnce(daoMock.findAll);
    });
  });

  describe("revoke", () => {
    it("should revoke an API key", async () => {
      daoMock.revoke.resolves();

      await repo.revoke("k4");
      sinon.assert.calledOnceWithExactly(daoMock.revoke, "k4");
    });
  });

  describe("delete", () => {
    it("should delete an API key", async () => {
      daoMock.delete.resolves();

      await repo.delete("k5");
      sinon.assert.calledOnceWithExactly(daoMock.delete, "k5");
    });
  });

  describe("update", () => {
    it("should update an API key", async () => {
      daoMock.update.resolves();

      const updates = { lastUsedAt: new Date() };
      await repo.update("k6", updates);
      sinon.assert.calledOnceWithExactly(daoMock.update, "k6", updates);
    });
  });
});