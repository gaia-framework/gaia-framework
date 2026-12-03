import { expect } from "chai";
import sinon from "sinon";
import { OAuthTempStateAppService } from "./OAuthTempStateAppService.js";
import { OAuthTempStateRepository } from "../../../domain/ports/repositories/OAuthTempStateRepository.js";
import { OAuthTempState } from "../../../../../shared/domain/models/OAuthTempState.js";
import { OAuthTokenTempStateOptions } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { OAuthTempStateRepositoryImpl } from "../../../infrastructure/persistence/repositories/OAuthTempStateRepositoryImpl.js";

describe("OAuthTempStateAppService", () => {
  let repo: sinon.SinonStubbedInstance<OAuthTempStateRepository>;
  let service: OAuthTempStateAppService;
  let sandbox: sinon.SinonSandbox;

  const fakeTempState: OAuthTempState = {
    state: "state123",
    userId: "user1",
    challenge: "challenge",
    codeVerifier: "verifier",
    redirectUri: "https://allowed.com",
    expiresAt: Date.now() + 10000,
    ip: "127.0.0.1",
    userAgent: "agent",
    txnId: "txn1",
    createdAt: new Date(),
    type: "oauth"
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repo = sandbox.createStubInstance(OAuthTempStateRepositoryImpl);
    service = new OAuthTempStateAppService(repo);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("should create temp state", async () => {
    repo.createTempState.resolves();
    const opts: OAuthTokenTempStateOptions = {
      codeVerifier: "verifier",
      redirectUri: "https://allowed.com",
      expiresAt: Date.now() + 10000,
      ip: "127.0.0.1",
      userAgent: "agent",
      challenge: "challenge",
      txnId: "txn1",
      type: "oauth"
    };
    await service.createTempState("user1", "state123", opts);
    sinon.assert.calledWith(repo.createTempState, "user1", "state123", opts);
  });

  it("should get temp state", async () => {
    repo.getTempState.resolves(fakeTempState);
    const result = await service.getTempState("state123");
    expect(result).to.deep.equal(fakeTempState);
    sinon.assert.calledWith(repo.getTempState, "state123");
  });

  it("should return null if temp state not found", async () => {
    repo.getTempState.resolves(null);
    const result = await service.getTempState("missing");
    expect(result).to.be.null;
    sinon.assert.calledWith(repo.getTempState, "missing");
  });

  it("should update temp state", async () => {
    repo.updateTempState.resolves();
    const updates = { redirectUri: "https://new.com" };
    await service.updateTempState("state123", updates);
    sinon.assert.calledWith(repo.updateTempState, "state123", updates);
  });

  it("should delete temp state", async () => {
    repo.deleteTempState.resolves();
    await service.deleteTempState("state123");
    sinon.assert.calledWith(repo.deleteTempState, "state123");
  });
});