import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from "sinon";
import { AdminAppServiceImpl } from "./AdminAppServiceImpl.js";
import { UserAppService } from "../../../user/application/services/UserAppService.js";
import { ApiKeyAppService } from "../../../auth/application/services/api-keys/ApiKeyAppService.js";
import { AllowedUserAppService } from "../../../auth/application/services/access-control/AllowedUserAppService.js";
import { AllowedUser } from "../../../auth/domain/models/AllowedUser.js";
import { User, UserType } from "../../../user/domain/models/User.js";
import { UserAppServiceImpl } from "../../../user/application/services/UserAppServiceImpl.js";
import { ApiKeyAppServiceImpl } from "../../../auth/application/services/api-keys/ApiKeyAppServiceImpl.js";
import { AllowedUserAppServiceImpl } from "../../../auth/application/services/access-control/AllowedUserAppServiceImpl.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { BotServiceCredentialStore } from '../ports/BotServiceCredentialStore.js';

chai.use(chaiAsPromised);

describe("AdminAppServiceImpl", () => {
  let userAppServiceMock: sinon.SinonStubbedInstance<UserAppService>;
  let apiKeyAppServiceMock: sinon.SinonStubbedInstance<ApiKeyAppService>;
  let allowedUserAppServiceMock: sinon.SinonStubbedInstance<AllowedUserAppService>;
  let loggerServiceMock: sinon.SinonStubbedInstance<LoggerService>;
  let botServiceCredentialStoreMock: sinon.SinonStubbedInstance<BotServiceCredentialStore>;
  let service: AdminAppServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    userAppServiceMock = sandbox.createStubInstance(UserAppServiceImpl);
    apiKeyAppServiceMock = sandbox.createStubInstance(ApiKeyAppServiceImpl);
    allowedUserAppServiceMock = sandbox.createStubInstance(AllowedUserAppServiceImpl);
    loggerServiceMock = sandbox.createStubInstance(WinstonLoggerService);
    botServiceCredentialStoreMock = {
      provision: sandbox.stub(),
      rotate: sandbox.stub(),
      deleteService: sandbox.stub(),
    } as sinon.SinonStubbedInstance<BotServiceCredentialStore>;

    service = new AdminAppServiceImpl(
      userAppServiceMock,
      apiKeyAppServiceMock,
      allowedUserAppServiceMock,
      botServiceCredentialStoreMock,
      loggerServiceMock
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("updateUserRole", () => {
    it("should update user role", async () => {
      userAppServiceMock.updateUserRole.resolves();
      await service.updateUserRole("u1", "admin");
      sinon.assert.calledOnceWithExactly(userAppServiceMock.updateUserRole, "u1", "admin");
    });
  });

  describe("getUsers", () => {
    it("should get users", async () => {
      const users: User[] = [
        {
          id: "u1",
          email: "test@example.com",
          status: "active",
          name: "Test",
          createdAt: new Date(),
          updatedAt: new Date(),
          role: "user",
          type: "user"
        }
      ];
      userAppServiceMock.getUsers.resolves(users);

      userAppServiceMock.getUserProviderSummaries.resolves([
        { userId: 'u1', provider: 'email' }, { userId: 'u1', provider: 'google' },
        { userId: 'u1', provider: 'google' }, { userId: 'other', provider: 'apple' },
      ]);
      Object.assign(users[0], { passwordHash: 'must-not-leak', authSessionVersion: 42 });
      const result = await service.getUsers();
      expect(result).to.deep.equal([{ id: 'u1', email: 'test@example.com', status: 'active', name: 'Test',
        createdAt: users[0].createdAt, updatedAt: users[0].updatedAt, role: 'user', type: 'user',
        servicePurpose: undefined, createdBy: undefined, providers: ['email', 'google'] }]);
      expect(JSON.stringify(result)).not.to.include('must-not-leak');
      expect(result[0]).not.to.have.property('authSessionVersion');
      sinon.assert.calledOnce(userAppServiceMock.getUsers);
    });
  });

  describe("getApiKeys", () => {
    it("should get API keys", async () => {
      const apiKeys = [
        {
          id: "k1",
          name: "Key1",
          userId: "u1",
          createdAt: new Date(),
          lastUsedAt: new Date(),
          authorizationMode: 'full' as const,
          capabilities: [],
        }
      ];
      apiKeyAppServiceMock.listAllApiKeys.resolves(apiKeys);

      const result = await service.getApiKeys();
      expect(result).to.equal(apiKeys);
      sinon.assert.calledOnce(apiKeyAppServiceMock.listAllApiKeys);
    });
  });

  describe("createApiKey", () => {
    it("should create API key", async () => {
      userAppServiceMock.getUsers.resolves([{
        id: 'u1', type: 'user', role: 'user', status: 'active', createdAt: new Date(), updatedAt: new Date(),
      }]);
      apiKeyAppServiceMock.createApiKey.resolves({
        apiKey: {
          id: 'k1',
          userId: 'u1',
          name: 'Key',
          hashedSecret: 'hash',
          createdAt: new Date(),
          authorizationMode: 'full',
          capabilities: [],
        },
        secret: 'apikey',
      });
      const options = { userId: "u1", name: "Key", createdBy: "admin" };
      const result = await service.createApiKey(options);
      expect(result).to.equal("apikey");
      sinon.assert.calledOnceWithExactly(apiKeyAppServiceMock.createApiKey, options);
    });

    it('rejects generic full-authority keys for bot services', async () => {
      userAppServiceMock.getUsers.resolves([{
        id: 'bot-1', type: 'service', servicePurpose: 'bot', role: 'user', status: 'active',
        createdAt: new Date(), updatedAt: new Date(),
      }]);

      await expect(service.createApiKey({ userId: 'bot-1', name: 'unsafe', createdBy: 'admin' }))
        .to.be.rejectedWith('fixed bot capability preset');
      sinon.assert.notCalled(apiKeyAppServiceMock.createApiKey);
    });
  });

  describe('bot service credentials', () => {
    it('provisions the service and scoped key through one transactional store operation', async () => {
      apiKeyAppServiceMock.prepareApiKeyCredential.resolves({
        apiKey: {
          id: 'key-1', userId: 'bot-1', name: 'Operations bot service', hashedSecret: 'hash',
          createdBy: 'admin', createdAt: new Date(), authorizationMode: 'scoped',
          capabilities: ['bot:create-link-token', 'bot:create-unlink-token', 'bot:exchange-external-user'],
        },
        secret: 'secret-once',
      });

      const result = await service.provisionBotService('Operations', 'admin');

      expect(result.apiKey.secret).to.equal('secret-once');
      expect(result.service.servicePurpose).to.equal('bot');
      sinon.assert.calledOnce(botServiceCredentialStoreMock.provision);
      sinon.assert.notCalled(userAppServiceMock.createUser);
      sinon.assert.notCalled(apiKeyAppServiceMock.createApiKey);
    });

    it('rotates a bot key atomically', async () => {
      const bot = {
        id: 'bot-1', name: 'Bot', type: 'service' as const, servicePurpose: 'bot' as const,
        role: 'user' as const, status: 'active' as const, createdAt: new Date(), updatedAt: new Date(),
      };
      userAppServiceMock.getUsers.resolves([bot]);
      apiKeyAppServiceMock.listAllApiKeys.resolves([{
        id: 'old-key', userId: bot.id, name: 'Bot key', createdAt: new Date(),
        authorizationMode: 'scoped', capabilities: ['bot:exchange-external-user'],
      }]);
      apiKeyAppServiceMock.prepareApiKeyCredential.resolves({
        apiKey: {
          id: 'new-key', userId: bot.id, name: 'Bot key', hashedSecret: 'hash', createdBy: 'admin',
          createdAt: new Date(), authorizationMode: 'scoped', capabilities: [
            'bot:create-link-token', 'bot:create-unlink-token', 'bot:exchange-external-user',
          ],
        },
        secret: 'new-secret',
      });

      await service.rotateBotServiceKey(bot.id, 'old-key', 'admin');

      sinon.assert.calledOnceWithExactly(
        botServiceCredentialStoreMock.rotate,
        bot.id,
        'old-key',
        sinon.match({ id: 'new-key' }),
      );
      sinon.assert.notCalled(apiKeyAppServiceMock.revokeApiKeyAsAdmin);
    });
  });

  describe("createUser", () => {
    it("should create user", async () => {
      userAppServiceMock.createUser.resolves();
      const options = {
        email: "test@example.com",
        name: "Test",
        provider: "email",
        role: "user",
        createdBy: "admin",
        type: "user" as UserType
      };
      await service.createUser(options);
      sinon.assert.calledOnceWithExactly(userAppServiceMock.createUser, options);
    });

    it('requires bot users to use the atomic bot-service operation', async () => {
      await expect(service.createUser({
        name: 'Bot', provider: 'service', role: 'user', createdBy: 'admin', type: 'service', servicePurpose: 'bot',
      })).to.be.rejectedWith('fixed bot capability preset');
      sinon.assert.notCalled(userAppServiceMock.createUser);
    });
  });

  describe("deleteUser", () => {
    it("should delete user if allowed", async () => {
      const users: User[] = [
        {
          id: "u2",
          email: "test@example.com",
          status: "active",
          name: "Test",
          createdAt: new Date(),
          updatedAt: new Date(),
          role: "user",
          type: 'user'
        }
      ];
      userAppServiceMock.getUsers.resolves(users);
      userAppServiceMock.deleteUser.resolves();

      await service.deleteUser("u2", { ...users[0], role: "admin" });
      sinon.assert.calledOnce(userAppServiceMock.deleteUser);
    });

    it('deletes a bot service and its credentials transactionally', async () => {
      const bot: User = {
        id: 'bot-1', type: 'service', servicePurpose: 'bot', role: 'user', status: 'active',
        createdAt: new Date(), updatedAt: new Date(),
      };
      userAppServiceMock.getUsers.resolves([bot]);
      botServiceCredentialStoreMock.deleteService.resolves(true);

      await service.deleteUser(bot.id, { ...bot, id: 'admin', role: 'admin', type: 'user' });

      sinon.assert.calledOnceWithExactly(botServiceCredentialStoreMock.deleteService, bot.id);
      sinon.assert.notCalled(userAppServiceMock.deleteUser);
    });

    it("should throw if user not found when deleting", async () => {
      userAppServiceMock.getUsers.resolves([]);
      await expect(service.deleteUser("badid", {
        id: "admin",
        role: "admin",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        type: "user" as UserType
      })).to.be.rejectedWith("User not found");
    });

    it("should throw if owner tries to delete themselves", async () => {
      const owner: User = {
        id: "owner1",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "owner",
        type: 'user'
      };
      userAppServiceMock.getUsers.resolves([owner]);
      await expect(service.deleteUser("owner1", owner)).to.be.rejectedWith("Owner cannot delete themselves");
    });

    it("should throw if user tries to delete another user", async () => {
      const user: User = {
        id: "u3",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      userAppServiceMock.getUsers.resolves([user]);
      await expect(service.deleteUser("u3", user)).to.be.rejectedWith("User cannot delete another user");
    });
  });

  describe("resolveExternalUser", () => {
    it("should resolve an external user", async () => {
      const user: User = {
        id: "u4",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      userAppServiceMock.resolveExternalUser.resolves(user);

      const result = await service.resolveExternalUser("email", "pid", "username");
      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(userAppServiceMock.resolveExternalUser, "email", "pid", "username");
    });
  });

  describe("lookupExternalUser", () => {
    it("returns linked true when a linked external user exists", async () => {
      const user: User = {
        id: "u4",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      userAppServiceMock.findLinkedExternalUser.resolves(user);

      const result = await service.lookupExternalUser("discord", "pid");

      expect(result).to.deep.equal({ linked: true, user: { id: "u4" } });
      sinon.assert.calledOnceWithExactly(userAppServiceMock.findLinkedExternalUser, "discord", "pid");
    });

    it("returns linked false when no linked external user exists", async () => {
      userAppServiceMock.findLinkedExternalUser.resolves(null);

      const result = await service.lookupExternalUser("discord", "pid");

      expect(result).to.deep.equal({ linked: false });
    });
  });

  describe("getAllowedUsers", () => {
    it("should get allowed users", async () => {
      const allowed: AllowedUser[] = [
        {
          id: "a1",
          email: "test@example.com",
          addedBy: "admin",
          addedAt: new Date()
        }
      ];
      allowedUserAppServiceMock.listAllowed.resolves(allowed);

      const result = await service.getAllowedUsers();
      expect(result).to.equal(allowed);
      sinon.assert.calledOnce(allowedUserAppServiceMock.listAllowed);
    });
  });

  describe("addAllowedUser", () => {
    it("should add allowed user", async () => {
      allowedUserAppServiceMock.allowEmail.resolves();
      await service.addAllowedUser("test@example.com", "admin");
      sinon.assert.calledOnceWithExactly(allowedUserAppServiceMock.allowEmail, "test@example.com", "admin");
    });
  });

  describe("removeAllowedUser", () => {
    it("should remove allowed user", async () => {
      allowedUserAppServiceMock.removeEmail.resolves();
      await service.removeAllowedUser("test@example.com");
      sinon.assert.calledOnceWithExactly(allowedUserAppServiceMock.removeEmail, "test@example.com");
    });
  });

  describe('account access recovery approvals', () => {
    it('should list pending recovery approvals', async () => {
      const requests = [
        {
          requestId: 'recovery-1',
          userId: 'user-1',
          email: 'admin@example.com',
          recoveryType: 'lost_all_factors',
          status: 'pending_admin_approval',
          requiresAdminApproval: true,
          availableAt: new Date('2026-04-06T00:00:00.000Z'),
          expiresAt: new Date('2026-04-09T00:00:00.000Z'),
          createdAt: new Date('2026-04-05T00:00:00.000Z'),
        },
      ] as any;
      userAppServiceMock.listPendingAccountAccessRecoveryApprovals.resolves(requests);

      const result = await service.listPendingAccountAccessRecoveryApprovals('owner-1');

      expect(result).to.equal(requests);
      sinon.assert.calledOnceWithExactly(userAppServiceMock.listPendingAccountAccessRecoveryApprovals, 'owner-1');
    });

    it('should approve a recovery request', async () => {
      userAppServiceMock.approveAccountAccessRecoveryRequest.resolves();

      await service.approveAccountAccessRecoveryRequest('recovery-1', 'owner-1', '1.2.3.4', 'UA');

      sinon.assert.calledOnceWithExactly(
        userAppServiceMock.approveAccountAccessRecoveryRequest,
        'recovery-1',
        'owner-1',
        '1.2.3.4',
        'UA'
      );
    });

    it('should reject a recovery request with a reason', async () => {
      userAppServiceMock.rejectAccountAccessRecoveryRequest.resolves();

      await service.rejectAccountAccessRecoveryRequest('recovery-1', 'owner-1', 'identity mismatch', '1.2.3.4', 'UA');

      sinon.assert.calledOnceWithExactly(
        userAppServiceMock.rejectAccountAccessRecoveryRequest,
        'recovery-1',
        'owner-1',
        'identity mismatch',
        '1.2.3.4',
        'UA'
      );
    });
  });
});
