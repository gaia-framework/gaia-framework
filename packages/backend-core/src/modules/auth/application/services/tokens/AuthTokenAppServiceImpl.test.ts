import { expect } from "chai";
import sinon from "sinon";
import { AuthTokenAppServiceImpl } from "./AuthTokenAppServiceImpl.js";
import { AuthTokenRepository } from "../../../domain/ports/repositories/AuthTokenRepository.js";
import { AuthToken, AuthTokenType } from "../../../domain/models/AuthToken.js";
import { AuthTokenRepositoryImpl } from "../../../infrastructure/persistence/repositories/AuthTokenRepositoryImpl.js";

describe("AuthTokenAppServiceImpl", () => {
  let repo: sinon.SinonStubbedInstance<AuthTokenRepository>;
  let service: AuthTokenAppServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repo = sinon.createStubInstance(AuthTokenRepositoryImpl);
    service = new AuthTokenAppServiceImpl(repo);
  });

  afterEach(() => {
    sandbox.restore();
  });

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
    repo.create.resolves(created);

    const result = await service.create(data);
    expect(result).to.equal(created);
    sinon.assert.calledOnceWithExactly(repo.create, data);
  });

  it("should find by token hash and type", async () => {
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
    repo.findByTokenHash.resolves(token);

    const result = await service.findByTokenHash(Buffer.from("hash2"), "password_reset");
    expect(result).to.equal(token);
    sinon.assert.calledOnceWithExactly(repo.findByTokenHash, Buffer.from("hash2"), "password_reset");
  });

  it("should find any token by token hash and type", async () => {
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
    repo.findAnyByTokenHash.resolves(token);

    const result = await service.findAnyByTokenHash(Buffer.from("hash2-any"), "account_recovery");
    expect(result).to.equal(token);
    sinon.assert.calledOnceWithExactly(repo.findAnyByTokenHash, Buffer.from("hash2-any"), "account_recovery");
  });

  it("should find active tokens by userId and type", async () => {
    const tokens: AuthToken[] = [
      { id: "a", userId: "u3", tokenHash: Buffer.from("hA"), type: "email_confirmation", expiresAt: new Date(), createdAt: new Date(), usedAt: null, revokedAt: null, requestedIp: null, requestedUserAgent: null, consumedIp: null, consumedUserAgent: null }
    ];
    repo.findActiveByUserId.resolves(tokens);

    const result = await service.findActiveByUserId("u3", "email_confirmation");
    expect(result).to.equal(tokens);
    sinon.assert.calledOnceWithExactly(repo.findActiveByUserId, "u3", "email_confirmation");
  });

  it("should mark token as used", async () => {
    repo.markUsed.resolves(true);

    await service.markUsed("at4", "1.2.3.4", "UA");
    sinon.assert.calledOnceWithExactly(repo.markUsed, "at4", "1.2.3.4", "UA");
  });

  it("records a sanitized replay rejection when a one-time token loses the consume race", async () => {
    const metricsService = { incrementCounter: sandbox.stub() };
    (service as unknown as { metricsService: typeof metricsService }).metricsService = metricsService;
    repo.markUsed.resolves(false);

    let rejection: unknown;
    try {
      await service.markUsed("at4", "1.2.3.4", "UA");
    } catch (error) {
      rejection = error;
    }

    expect(rejection).to.be.instanceOf(Error);
    expect((rejection as Error).message).to.equal("Authentication artifact is no longer active");

    sinon.assert.calledOnceWithExactly(
      metricsService.incrementCounter,
      "auth_artifact_replay_rejections_total",
    );
  });

  it("should mark token as revoked", async () => {
    repo.markRevoked.resolves();

    await service.markRevoked("at5");
    sinon.assert.calledOnceWithExactly(repo.markRevoked, "at5");
  });

  it("should delete expired tokens", async () => {
    repo.deleteExpired.resolves(2);

    const result = await service.deleteExpired();
    expect(result).to.equal(2);
    sinon.assert.calledOnce(repo.deleteExpired);
  });
});
