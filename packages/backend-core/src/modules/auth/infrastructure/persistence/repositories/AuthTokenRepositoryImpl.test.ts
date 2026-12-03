import { expect } from "chai";
import sinon from "sinon";
import { AuthTokenRepositoryImpl } from "./AuthTokenRepositoryImpl.js";
import { AuthToken, AuthTokenType } from "../../../domain/models/AuthToken.js";
import { AuthTokenDao } from "../dao/AuthTokenDao.js";

describe("AuthTokenRepositoryImpl", () => {
  let daoMock: sinon.SinonStubbedInstance<AuthTokenDao>;
  let repo: AuthTokenRepositoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    daoMock = {
      create: sandbox.stub(),
      findByTokenHash: sandbox.stub(),
      findAnyByTokenHash: sandbox.stub(),
      findActiveByUserId: sandbox.stub(),
      markUsed: sandbox.stub(),
      markRevoked: sandbox.stub(),
      deleteExpired: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<AuthTokenDao>;
    repo = new AuthTokenRepositoryImpl(daoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("create", () => {
    it("should create an auth token", async () => {
      const data = {
        userId: "u1",
        tokenHash: Buffer.from("hash1"),
        type: "email_confirmation" as AuthTokenType,
        expiresAt: new Date(),
        requestedIp: "1.2.3.4",
        requestedUserAgent: "UA",
        usedAt: null,
        revokedAt: null,
        consumedIp: null,
        consumedUserAgent: null
      };
      const created: AuthToken = {
        id: "at1",
        createdAt: new Date(),
        ...data
      };
      daoMock.create.resolves(created);

      const result = await repo.create(data);
      expect(result).to.equal(created);
      sinon.assert.calledOnceWithExactly(daoMock.create, data);
    });
  });

  describe("findByTokenHash", () => {
    it("should find token by hash and type", async () => {
      const token: AuthToken = {
        id: "at2",
        userId: "u2",
        tokenHash: Buffer.from("hash2"),
        type: "password_reset",
        expiresAt: new Date(),
        createdAt: new Date(),
        usedAt: null,
        revokedAt: null,
        requestedIp: "1.2.3.4",
        requestedUserAgent: "UA",
        consumedIp: null,
        consumedUserAgent: null
      };
      daoMock.findByTokenHash.resolves(token);

      const result = await repo.findByTokenHash(Buffer.from("hash2"), "password_reset");
      expect(result).to.equal(token);
      sinon.assert.calledOnceWithExactly(daoMock.findByTokenHash, Buffer.from("hash2"), "password_reset");
    });

    it("should return undefined if not found", async () => {
      daoMock.findByTokenHash.resolves(undefined);

      const result = await repo.findByTokenHash(Buffer.from("notfound"), "email_confirmation");
      expect(result).to.be.undefined;
      sinon.assert.calledOnceWithExactly(daoMock.findByTokenHash, Buffer.from("notfound"), "email_confirmation");
    });
  });

  describe("findAnyByTokenHash", () => {
    it("should find any token by hash and type regardless of active state", async () => {
      const token: AuthToken = {
        id: "at2-any",
        userId: "u2",
        tokenHash: Buffer.from("hash2-any"),
        type: "account_recovery",
        expiresAt: new Date(),
        createdAt: new Date(),
        usedAt: new Date(),
        revokedAt: null,
        requestedIp: "1.2.3.4",
        requestedUserAgent: "UA",
        consumedIp: null,
        consumedUserAgent: null
      };
      daoMock.findAnyByTokenHash.resolves(token);

      const result = await repo.findAnyByTokenHash(Buffer.from("hash2-any"), "account_recovery");
      expect(result).to.equal(token);
      sinon.assert.calledOnceWithExactly(daoMock.findAnyByTokenHash, Buffer.from("hash2-any"), "account_recovery");
    });

    it("should return undefined if no token is found in any state", async () => {
      daoMock.findAnyByTokenHash.resolves(undefined);

      const result = await repo.findAnyByTokenHash(Buffer.from("missing"), "account_recovery");
      expect(result).to.be.undefined;
      sinon.assert.calledOnceWithExactly(daoMock.findAnyByTokenHash, Buffer.from("missing"), "account_recovery");
    });
  });

  describe("findActiveByUserId", () => {
    it("should find active tokens by userId and type", async () => {
      const tokens: AuthToken[] = [
        { id: "a", userId: "u3", tokenHash: Buffer.from("hA"), type: "email_confirmation", expiresAt: new Date(), createdAt: new Date(), usedAt: null, revokedAt: null, requestedIp: null, requestedUserAgent: null, consumedIp: null, consumedUserAgent: null },
        { id: "b", userId: "u3", tokenHash: Buffer.from("hB"), type: "email_confirmation", expiresAt: new Date(), createdAt: new Date(), usedAt: null, revokedAt: null, requestedIp: null, requestedUserAgent: null, consumedIp: null, consumedUserAgent: null }
      ];
      daoMock.findActiveByUserId.resolves(tokens);

      const result = await repo.findActiveByUserId("u3", "email_confirmation");
      expect(result).to.equal(tokens);
      sinon.assert.calledOnceWithExactly(daoMock.findActiveByUserId, "u3", "email_confirmation");
    });
  });

  describe("markUsed", () => {
    it("should mark token as used", async () => {
      daoMock.markUsed.resolves();

      await repo.markUsed("at4", "1.2.3.4", "UA");
      sinon.assert.calledOnceWithExactly(daoMock.markUsed, "at4", "1.2.3.4", "UA");
    });
  });

  describe("markRevoked", () => {
    it("should mark token as revoked", async () => {
      daoMock.markRevoked.resolves();

      await repo.markRevoked("at5");
      sinon.assert.calledOnceWithExactly(daoMock.markRevoked, "at5");
    });
  });

  describe("deleteExpired", () => {
    it("should delete expired tokens", async () => {
      daoMock.deleteExpired.resolves(2);

      const result = await repo.deleteExpired();
      expect(result).to.equal(2);
      sinon.assert.calledOnce(daoMock.deleteExpired);
    });
  });
});