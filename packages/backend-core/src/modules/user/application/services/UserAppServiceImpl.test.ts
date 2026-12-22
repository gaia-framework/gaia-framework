import { expect } from "chai";
import sinon from "sinon";
import { UserAppServiceImpl } from "./UserAppServiceImpl.js";
import { UserService } from "../../domain/services/UserService.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { UserRegistrationDto } from "../dtos/requests/UserRegistrationDto.js";
import { MsEntraUserRegistrationDto } from "../../../../core/application/dtos/users/responses/UserDto.js";
import { User } from "../../domain/models/User.js";
import { UserServiceImpl } from "../../domain/services/UserServiceImpl.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import type { UserInstructionService } from '../../../../shared/application/services/users/UserInstructionService.js';

describe("UserAppServiceImpl", () => {
  let userServiceMock: sinon.SinonStubbedInstance<UserService>;
  let loggerMock: sinon.SinonStubbedInstance<LoggerService>;
  let userAppService: UserAppServiceImpl;
  let userInstructionService: sinon.SinonStubbedInstance<UserInstructionService>;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    userServiceMock = sandbox.createStubInstance(UserServiceImpl);
    loggerMock = sandbox.createStubInstance(WinstonLoggerService);
    userInstructionService = {
      get: sandbox.stub().resolves({ instructions: null, updatedAt: null }),
      replace: sandbox.stub().resolves({ instructions: null, updatedAt: null }),
    } as sinon.SinonStubbedInstance<UserInstructionService>;
    userAppService = new UserAppServiceImpl(userServiceMock, loggerMock, userInstructionService);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("registerUser", () => {
    it("should register a user", async () => {
      const dto: UserRegistrationDto = { email: "test@example.com", password: "pass", name: "Test" };
      const user: User = {
        id: "u1",
        email: dto.email,
        status: "pending",
        name: dto.name,
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      userServiceMock.registerUser.resolves(user);
      const result = await userAppService.registerUser(dto, "1.2.3.4", "UA");

      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(userServiceMock.registerUser, dto, "1.2.3.4", "UA");
      sinon.assert.calledOnceWithExactly(loggerMock.info, "Registering user");
    });
  });

  describe('custom instructions', () => {
    it('returns canonical instructions with an ISO timestamp', async () => {
      const updatedAt = new Date('2026-08-05T12:00:00.000Z');
      userInstructionService.get.resolves({ instructions: 'Be concise', updatedAt });

      expect(await userAppService.getCustomInstructions('u1')).to.deep.equal({
        instructions: 'Be concise',
        updatedAt: updatedAt.toISOString(),
      });
      sinon.assert.calledOnceWithExactly(userInstructionService.get, 'u1');
    });

    it('passes replacement ownership through the authenticated user id', async () => {
      userInstructionService.replace.resolves({ instructions: null, updatedAt: null });

      expect(await userAppService.replaceCustomInstructions('u1', null)).to.deep.equal({
        instructions: null,
        updatedAt: null,
      });
      sinon.assert.calledOnceWithExactly(userInstructionService.replace, 'u1', null);
    });
  });

  describe("registerMsEntraUser", () => {
    it("should register an MsEntra user", async () => {
      const dto: MsEntraUserRegistrationDto = {
        providerUserId: "pid",
        providerNamespace: 'entra-org:00000000-0000-4000-8000-000000000001',
        email: "msentra@example.com",
        name: "MsEntra",
      };
      const user: User = {
        id: "u3",
        email: dto.email,
        status: "active",
        name: dto.name,
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      userServiceMock.registerMsEntraUser.resolves(user);
      const result = await userAppService.registerMsEntraUser(dto);

      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(userServiceMock.registerMsEntraUser, dto);
    });
  });

  describe("registerAppleUser", () => {
    it("should register an Apple user", async () => {
      const providerUserId = "appleid";
      const email = "apple@example.com";
      const name = "Apple User";
      const user: User = {
        id: "u4",
        email,
        status: "active",
        name,
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      userServiceMock.registerAppleUser.resolves(user);
      const result = await userAppService.registerAppleUser(providerUserId, email, name);

      expect(result).to.equal(user.id);
      sinon.assert.calledOnceWithExactly(userServiceMock.registerAppleUser, providerUserId, email, name);
    });
  });

  describe("addEmailSignInMethod", () => {
    it("should delegate adding an email sign-in method", async () => {
      const identity = {
        id: 'identity-1',
        userId: 'user-1',
        provider: 'email',
        providerUserId: 'owner@example.com',
        email: 'owner@example.com',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any;

      userServiceMock.addEmailSignInMethod.resolves(identity);

      const result = await userAppService.addEmailSignInMethod('user-1', 'owner@example.com', 'password-123', '1.2.3.4', 'UA');

      expect(result).to.equal(identity);
      sinon.assert.calledOnceWithExactly(
        userServiceMock.addEmailSignInMethod,
        'user-1',
        'owner@example.com',
        'password-123',
        '1.2.3.4',
        'UA'
      );
    });
  });

  describe("updateProfileName", () => {
    it("should delegate profile name updates", async () => {
      const user: User = {
        id: 'user-1',
        email: 'owner@example.com',
        status: 'active',
        name: 'Jarvis Operator',
        createdAt: new Date(),
        updatedAt: new Date(),
        role: 'user',
        type: 'user',
      };

      userServiceMock.updateProfileName.resolves(user);

      const result = await userAppService.updateProfileName('user-1', 'Jarvis Operator');

      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(userServiceMock.updateProfileName, 'user-1', 'Jarvis Operator');
    });
  });

  describe("updateAuthenticatorNickname", () => {
    it("should delegate passkey nickname updates", async () => {
      userServiceMock.updateAuthenticatorNickname.resolves();

      await userAppService.updateAuthenticatorNickname('user-1', 'auth-1', 'Work laptop');

      sinon.assert.calledOnceWithExactly(userServiceMock.updateAuthenticatorNickname, 'user-1', 'auth-1', 'Work laptop');
    });
  });

  describe("confirmEmail", () => {
    it("should confirm email", async () => {
      userServiceMock.confirmEmail.resolves();

      await userAppService.confirmEmail("token123");
      sinon.assert.calledOnceWithExactly(userServiceMock.confirmEmail, "token123");
    });
  });

  describe("resolveExternalUser", () => {
    it("should resolve user by provider id", async () => {
      const user: User = {
        id: "userX",
        email: "userx@example.com",
        status: "active",
        name: "username",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: 'user'
      };
      userServiceMock.resolveExternalUser.resolves(user);

      const result = await userAppService.resolveExternalUser("provider", "pid", "username");
      expect(result).to.equal(user);
      sinon.assert.calledOnceWithExactly(userServiceMock.resolveExternalUser, "provider", "pid", "username");
    });
  });

  describe("findByRole", () => {
    it("should find users by role", async () => {
      userServiceMock.findByRole.resolves(["userA", "userB"] as any);

      const result = await userAppService.findByRole("admin");
      expect(result).to.deep.equal(["userA", "userB"]);
      sinon.assert.calledOnceWithExactly(userServiceMock.findByRole, "admin");
    });
  });

  describe("unlinkIdentity", () => {
    it("should unlink identity", async () => {
      userServiceMock.unlinkIdentity.resolves();

      await userAppService.unlinkIdentity("userId", "identityId");

      sinon.assert.calledOnceWithExactly(userServiceMock.unlinkIdentity, "userId", "identityId");
    });
  });

  describe("changePassword", () => {
    it("should delegate password changes", async () => {
      userServiceMock.changePassword.resolves();

      await userAppService.changePassword(
        'user-1',
        {
          currentPassword: 'old-password',
          newPassword: 'new-password-123',
        },
        '1.2.3.4',
        'UA'
      );

      sinon.assert.calledOnceWithExactly(
        userServiceMock.changePassword,
        'user-1',
        {
          currentPassword: 'old-password',
          newPassword: 'new-password-123',
        },
        '1.2.3.4',
        'UA'
      );
    });
  });

  describe("updateUserRole", () => {
    it("should update user role", async () => {
      userServiceMock.updateUserRole.resolves();

      await userAppService.updateUserRole("userId", "admin");
      sinon.assert.calledOnceWithExactly(userServiceMock.updateUserRole, "userId", "admin");
      sinon.assert.calledWith(loggerMock.info, sinon.match.string);
    });
  });

  describe("getUsers", () => {
    it("should get users", async () => {
      userServiceMock.getUsers.resolves(["user1", "user2"] as any);

      const result = await userAppService.getUsers();
      expect(result).to.deep.equal(["user1", "user2"]);
      sinon.assert.calledOnce(userServiceMock.getUsers);
    });
  });

  describe("getActiveBotServiceUserIds", () => {
    it("should get active Bot Service user IDs", async () => {
      userServiceMock.getActiveBotServiceUserIds.resolves(["service-1", "service-2"]);

      const result = await userAppService.getActiveBotServiceUserIds();

      expect(result).to.deep.equal(["service-1", "service-2"]);
      sinon.assert.calledOnce(userServiceMock.getActiveBotServiceUserIds);
    });
  });

  describe("createUser", () => {
    it("should create user", async () => {
      userServiceMock.createUser.resolves();

      await userAppService.createUser({
        email: "new@example.com",
        name: "New User",
        provider: "email",
        role: "user",
        createdBy: "admin",
        type: 'user'
      });
      sinon.assert.calledOnceWithExactly(userServiceMock.createUser, {
        email: "new@example.com",
        name: "New User",
        provider: "email",
        role: "user",
        createdBy: "admin",
        type: 'user'
      });
    });
  });

  describe("deleteUser", () => {
    it("should delete user", async () => {
      userServiceMock.deleteUser.resolves();

      await userAppService.deleteUser("userId");
      sinon.assert.calledOnceWithExactly(userServiceMock.deleteUser, "userId");
    });
  });

  describe('account access recovery', () => {
    const status = {
      requestId: 'recovery-1',
      userId: 'user-1',
      email: 'user@example.com',
      recoveryType: 'lost_all_factors',
      status: 'pending_delay',
      requiresAdminApproval: false,
      availableAt: new Date('2026-04-06T00:00:00.000Z'),
      expiresAt: new Date('2026-04-09T00:00:00.000Z'),
      createdAt: new Date('2026-04-05T00:00:00.000Z'),
    } as any;

    it('delegates recovery request creation', async () => {
      userServiceMock.requestAccountAccessRecovery.resolves();

      await userAppService.requestAccountAccessRecovery({ email: 'user@example.com', recoveryType: 'lost_all_factors' }, '1.2.3.4', 'UA');

      sinon.assert.calledOnceWithExactly(
        userServiceMock.requestAccountAccessRecovery,
        { email: 'user@example.com', recoveryType: 'lost_all_factors' },
        '1.2.3.4',
        'UA'
      );
    });

    it('delegates recovery status lookup', async () => {
      userServiceMock.getAccountAccessRecoveryStatus.resolves(status);

      const result = await userAppService.getAccountAccessRecoveryStatus('token-1', '1.2.3.4', 'UA');

      expect(result).to.equal(status);
      sinon.assert.calledOnceWithExactly(userServiceMock.getAccountAccessRecoveryStatus, 'token-1', '1.2.3.4', 'UA');
    });

    it('delegates recovery completion', async () => {
      userServiceMock.completeAccountAccessRecovery.resolves();

      await userAppService.completeAccountAccessRecovery('token-1', 'new-password', '1.2.3.4', 'UA');

      sinon.assert.calledOnceWithExactly(userServiceMock.completeAccountAccessRecovery, 'token-1', 'new-password', '1.2.3.4', 'UA');
    });

    it('delegates recovery cancellation', async () => {
      userServiceMock.cancelAccountAccessRecovery.resolves();

      await userAppService.cancelAccountAccessRecovery('token-1', '1.2.3.4', 'UA');

      sinon.assert.calledOnceWithExactly(userServiceMock.cancelAccountAccessRecovery, 'token-1', '1.2.3.4', 'UA');
    });

    it('delegates pending approval listing', async () => {
      userServiceMock.listPendingAccountAccessRecoveryApprovals.resolves([status]);

      const result = await userAppService.listPendingAccountAccessRecoveryApprovals('owner-1');

      expect(result).to.deep.equal([status]);
      sinon.assert.calledOnceWithExactly(userServiceMock.listPendingAccountAccessRecoveryApprovals, 'owner-1');
    });

    it('delegates recovery approval', async () => {
      userServiceMock.approveAccountAccessRecoveryRequest.resolves();

      await userAppService.approveAccountAccessRecoveryRequest('recovery-1', 'owner-1', '1.2.3.4', 'UA');

      sinon.assert.calledOnceWithExactly(userServiceMock.approveAccountAccessRecoveryRequest, 'recovery-1', 'owner-1', '1.2.3.4', 'UA');
    });

    it('delegates recovery rejection', async () => {
      userServiceMock.rejectAccountAccessRecoveryRequest.resolves();

      await userAppService.rejectAccountAccessRecoveryRequest('recovery-1', 'owner-1', 'identity mismatch', '1.2.3.4', 'UA');

      sinon.assert.calledOnceWithExactly(
        userServiceMock.rejectAccountAccessRecoveryRequest,
        'recovery-1',
        'owner-1',
        'identity mismatch',
        '1.2.3.4',
        'UA'
      );
    });
  });
});
