import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { RedisClientManager } from "../../../../shared/cache/redis/RedisClientManager.js";
import type { AuthorizationSessionRepository } from "../../domain/ports/repositories/AuthorizationSessionRepository.js";
import { AuthorizationSessionStatusService } from "./AuthorizationSessionStatusService.js";
import type { MicrosoftIdentityGateway } from '../../application/ports/MicrosoftIdentityGateway.js';

describe("AuthorizationSessionStatusService", () => {
  const activeSession = { id: "session-1" } as Awaited<ReturnType<AuthorizationSessionRepository["findActive"]>>;

  function build(options: { redisValue?: string | null; redisFailure?: boolean; sessionAllowed?: boolean } = {}) {
    const findActive = sinon.stub().resolves(activeSession);
    const repository = { findActive } as unknown as AuthorizationSessionRepository;
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalNumber.withArgs("auth.accessTokens.lifetimeSeconds").returns(900);
    config.getOptionalNumber.withArgs("auth.accessTokens.clockToleranceSeconds").returns(30);
    const logger = {
      info: sinon.stub(), debug: sinon.stub(), warn: sinon.stub(), error: sinon.stub(),
    } satisfies LoggerService;
    const get = options.redisFailure
      ? sinon.stub().rejects(new Error("redis unavailable"))
      : sinon.stub().resolves(options.redisValue ?? null);
    const set = sinon.stub().resolves("OK");
    const redis = {
      isConnected: sinon.stub().returns(true),
      getClient: sinon.stub().returns({ get, set }),
    } as unknown as RedisClientManager;
    const microsoft = {
      policy: {
        enabled: true, appClientId: 'client', appRegistrationTenantId: '00000000-0000-4000-8000-000000000001',
        organizationTenantPolicy: { mode: 'single', allowedTenantIds: [] }, enablePersonalAccounts: false,
        requiredDelegatedScopes: ['api.access'], authority: 'https://login.microsoftonline.com/00000000-0000-4000-8000-000000000001',
      },
      verifyHumanCredential: sinon.stub(),
      isSessionAllowed: sinon.stub().returns(options.sessionAllowed ?? true),
    } as MicrosoftIdentityGateway;
    return { service: new AuthorizationSessionStatusService(repository, config, logger, microsoft, redis), findActive, get, set, logger, microsoft };
  }

  it("denies a distributed tombstone without consulting the database", async () => {
    const { service, findActive } = build({ redisValue: "1" });

    expect(await service.isActive("session-1", "user-1", 0)).to.equal(false);
    sinon.assert.notCalled(findActive);
  });

  it("uses the authoritative database on a cache miss", async () => {
    const { service, findActive } = build();

    expect(await service.isActive("session-1", "user-1", 0)).to.equal(true);
    sinon.assert.calledOnceWithExactly(findActive, "session-1", "user-1", 0, sinon.match.date);
  });

  it("falls back to the database when Redis is unavailable", async () => {
    const { service, findActive, logger } = build({ redisFailure: true });

    expect(await service.isActive("session-1", "user-1", 0)).to.equal(true);
    sinon.assert.calledOnce(findActive);
    sinon.assert.calledWith(logger.warn, "Authorization session revocation cache lookup failed", {
      category: "session_cache_unavailable",
    });
  });

  it("denies a session that no longer satisfies the Microsoft tenant policy", async () => {
    const { service, microsoft } = build({ sessionAllowed: false });

    expect(await service.isActive("session-1", "user-1", 0)).to.equal(false);
    sinon.assert.calledOnceWithExactly(microsoft.isSessionAllowed as sinon.SinonStub, activeSession);
  });

  it("denies a locally recorded revocation even when Redis later misses", async () => {
    const { service, findActive, set } = build();

    await service.markRevoked(["session-1", "session-1"]);

    expect(await service.isActive("session-1", "user-1", 0)).to.equal(false);
    sinon.assert.calledOnce(set);
    sinon.assert.notCalled(findActive);
  });
});
