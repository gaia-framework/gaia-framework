import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { AdminController } from "./AdminController.js";
import { AdminAppService } from "../../../application/services/AdminAppService.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { User } from "../../../../user/domain/models/User.js";
import { AllowedUser } from "../../../../auth/domain/models/AllowedUser.js";
import { AllowedUserDto } from "../../../application/dtos/requests/AllowedUserDto.js";
import { CreateApiKeyDto } from "../../../application/dtos/requests/CreateApiKeyDto.js";
import { CreateUserDto } from "../../../application/dtos/requests/CreateUserDto.js";
import { ResolveExternalUserRequestDto } from "../../../application/dtos/requests/ResolveExternalUserRequestDto.js";
import { UpdateUserRoleDto } from "../../../application/dtos/requests/UpdateUserRoleDto.js";
import { ZodError } from "zod";
import { AdminAppServiceImpl } from "../../../application/services/AdminAppServiceImpl.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { AssuranceEvaluationService } from '../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssuranceEvaluationServiceImpl } from '../../../../../core/infrastructure/services/security/AssuranceEvaluationServiceImpl.js';
import { ConfigService } from '@gaia-framework/config';
import { AuthTokenAppService } from '../../../../auth/application/services/tokens/AuthTokenAppService.js';
import { AuthTokenAppServiceImpl } from '../../../../auth/application/services/tokens/AuthTokenAppServiceImpl.js';
import type { OperationsStatusService } from '../../../../../shared/interfaces/OperationsStatusService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

describe("AdminController", () => {
  let sandbox: sinon.SinonSandbox;
  let adminAppServiceStub: sinon.SinonStubbedInstance<AdminAppService>;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let assuranceEvaluationServiceStub: sinon.SinonStubbedInstance<AssuranceEvaluationService>;
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;
  let authTokenAppServiceStub: sinon.SinonStubbedInstance<AuthTokenAppService>;
  let operationsStatusServiceStub: OperationsStatusService;
  let controller: AdminController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    adminAppServiceStub = sandbox.createStubInstance<AdminAppService>(AdminAppServiceImpl);
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    assuranceEvaluationServiceStub = sandbox.createStubInstance<AssuranceEvaluationService>(AssuranceEvaluationServiceImpl as any);
    configServiceStub = sandbox.createStubInstance<ConfigService>(ConfigService as any);
    authTokenAppServiceStub = sandbox.createStubInstance<AuthTokenAppService>(AuthTokenAppServiceImpl as any);
    operationsStatusServiceStub = { getStatus: sandbox.stub() };
    configServiceStub.getString.withArgs('auth.identityLinkTokenHmacKey').returns('test-hmac-key');
    assuranceEvaluationServiceStub.evaluate.returns({
      satisfied: true,
      enabled: true,
      action: 'admin_role_change',
      requiredLevel: 'phishing_resistant',
      currentLevel: 'phishing_resistant',
      methods: ['passkey'],
      reason: 'met',
    });
    controller = new AdminController(
      adminAppServiceStub,
      loggerServiceStub,
      assuranceEvaluationServiceStub,
      configServiceStub,
      authTokenAppServiceStub,
      operationsStatusServiceStub,
    );

    req = nodeMocksHttp.createRequest();
    res = nodeMocksHttp.createResponse();
    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
    sinon.stub(res, "send").callsFake(function (payload) {
      res._getSend = payload;
      return res;
    });
    sinon.stub(res, "set").callsFake(() => res);
    sinon.stub(res, "end").callsFake(function (payload) {
      res._getEnd = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('credential verification preview', () => {
    it('reports the requirement for the same principal used to authorize creation', () => {
      req.userId = 'admin1';
      req.authType = 'bearer';
      configServiceStub.getOptionalNumber.withArgs('auth.assurance.recentAuthMaxAgeMinutes').returns(9);
      assuranceEvaluationServiceStub.evaluate.returns({
        action: 'admin_credential_management', enabled: true, satisfied: false,
        requiredLevel: 'phishing_resistant', currentLevel: 'baseline', methods: ['bearer'], reason: 'insufficient_level',
      });

      controller.getCredentialVerification(req, res);
      sinon.assert.calledOnceWithExactly(assuranceEvaluationServiceStub.evaluate, 'admin_credential_management',
        sinon.match({ userId: 'admin1', authType: 'bearer' }), 'preview');
      expect(res._getJSON).to.deep.equal({ requiredLevel: 'phishing_resistant', satisfied: false, maxAgeMinutes: 9 });
      sinon.assert.notCalled(adminAppServiceStub.provisionBotService);
    });

    it('denies a credential preview to an API-key session', () => {
      assuranceEvaluationServiceStub.evaluate.returns({
        action: 'admin_credential_management', enabled: true, satisfied: false,
        requiredLevel: 'elevated', currentLevel: 'baseline', methods: ['apiKey'], reason: 'api_key_disallowed',
      });

      controller.getCredentialVerification(req, res);
      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.details.reason).to.equal('api_key_disallowed');
    });
  });

  describe("updateUserRole", () => {
    it("should return 400 if validation fails", async () => {
      req.body = { role: 123 } as unknown as UpdateUserRoleDto;
      req.params = { id: "user1" };
      await controller.updateUserRole(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.instanceOf(ZodError);
    });

    it("should update user role and return 200", async () => {
      req.body = { role: "admin" } as UpdateUserRoleDto;
      req.params = { id: "user1" };
      req.userId = 'owner1';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.updateUserRole.resolves();

      await controller.updateUserRole(req as any, res as any);

      expect(adminAppServiceStub.updateUserRole.calledOnceWith("user1", "admin")).to.equal(true);
      expect(res.statusCode).to.equal(200);
      expect(res._getSend).to.equal("User role updated successfully");
    });

    it("should handle errors and return 500", async () => {
      req.body = { role: "admin" } as UpdateUserRoleDto;
      req.params = { id: "user1" };
      req.userId = 'owner1';
      adminAppServiceStub.updateUserRole.rejects(new Error("fail"));

      await controller.updateUserRole(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Internal Server Error");
    });

    it('should return 403 when admin role change assurance is not satisfied', async () => {
      req.body = { role: 'admin' } as UpdateUserRoleDto;
      req.params = { id: 'user1' };
      req.userId = 'owner1';
      req.authType = 'bearer';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_role_change',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });

      await controller.updateUserRole(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('Additional verification is required before changing user roles.');
      sinon.assert.notCalled(adminAppServiceStub.updateUserRole);
    });

    it('returns the typed final-owner conflict', async () => {
      req.body = { role: 'admin' } as UpdateUserRoleDto;
      req.params = { id: 'owner-1' };
      req.userId = 'owner-2';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.updateUserRole.rejects(new AppError(
        409,
        'At least one active owner must remain.',
        { code: 'last_owner_required' },
      ));

      await controller.updateUserRole(req as any, res as any);

      expect(res.statusCode).to.equal(409);
      expect(res._getJSON.code).to.equal('last_owner_required');
    });
  });

  describe("getUsers", () => {
    it("should return 200 and users", async () => {
      const users: User[] = [
        {
          id: "u1",
          status: "active",
          createdAt: new Date(),
          updatedAt: new Date(),
          role: "admin",
          type: 'user'
        }
      ];
      adminAppServiceStub.getUsers.resolves(users.map(user => ({ ...user, providers: [] })));

      await controller.getUsers(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal(users.map(user => ({ ...user, providers: [] })));
    });

    it("should handle errors and return 500", async () => {
      adminAppServiceStub.getUsers.rejects(new Error("fail"));

      await controller.getUsers(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Internal Server Error");
    });
  });

  describe("listApiKeys", () => {
    it("should return 200 and api keys", async () => {
      const apiKeys = [
        {
          id: "key1",
          userId: "user1",
          name: "API Key 1",
          createdAt: new Date(),
          lastUsedAt: new Date(),
          authorizationMode: "full" as const,
          capabilities: [],
        },
      ];
      adminAppServiceStub.getApiKeys.resolves(apiKeys);

      await controller.listApiKeys(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal(apiKeys);
    });

    it("should handle errors and return 500", async () => {
      adminAppServiceStub.getApiKeys.rejects(new Error("fail"));

      await controller.listApiKeys(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Internal Server Error");
    });
  });

  describe("createApiKey", () => {
    it("should return 401 if userId is missing", async () => {
      req.body = { userId: "u1", name: "key" } as CreateApiKeyDto;
      req.userId = undefined;
      await controller.createApiKey(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal("Unauthorized: Missing userId");
    });

    it("should return 400 if validation fails", async () => {
      req.body = { userId: 123, name: "key" } as unknown as CreateApiKeyDto;
      req.userId = "admin1";
      await controller.createApiKey(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.instanceOf(ZodError);
    });

    it("should create api key and return 201", async () => {
      req.body = { userId: "u1", name: "key" } as CreateApiKeyDto;
      req.userId = "admin1";
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.createApiKey.resolves("apikey123");

      await controller.createApiKey(req as any, res as any);

      expect(adminAppServiceStub.createApiKey.calledOnceWith({
        userId: "u1",
        name: "key",
        createdBy: "admin1"
      })).to.equal(true);
      expect(res.statusCode).to.equal(201);
      expect(res._getJSON.apiKey).to.equal("apikey123");
    });

    it('should return 403 when Admin credential-management assurance is not satisfied', async () => {
      req.body = { userId: 'u1', name: 'key' } as CreateApiKeyDto;
      req.userId = 'admin1';
      req.authType = 'bearer';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });

      await controller.createApiKey(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON).to.deep.equal({
        error: 'Additional verification is required.',
        message: 'Additional verification is required.',
        code: 'assurance_required',
        details: {
          action: 'admin_credential_management',
          requiredLevel: 'phishing_resistant',
          currentLevel: 'baseline',
          reason: 'insufficient_level',
          maxAgeMinutes: 15,
        },
      });
      sinon.assert.notCalled(adminAppServiceStub.createApiKey);
    });

    it("should handle errors and return 500", async () => {
      req.body = { userId: "u1", name: "key" } as CreateApiKeyDto;
      req.userId = "admin1";
      adminAppServiceStub.createApiKey.rejects(new Error("fail"));

      await controller.createApiKey(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Internal Server Error");
    });
  });

  describe('bot service credentials', () => {
    it('creates a bot service only from a phishing-resistant session', async () => {
      req.body = { name: 'Production bots' };
      req.userId = 'admin-1';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.provisionBotService.resolves({
        service: { id: 'bot-1', name: 'Production bots', type: 'service', servicePurpose: 'bot', status: 'active' },
        apiKey: {
          id: 'key-1', name: 'bot', authorizationMode: 'scoped',
          capabilities: ['bot:exchange-external-user', 'bot:create-link-token', 'bot:create-unlink-token'],
          secret: 'one-time-secret',
        },
      });

      await controller.createBotService(req as any, res as any);

      expect(res.statusCode).to.equal(201);
      expect(res._getJSON.apiKey.secret).to.equal('one-time-secret');
      sinon.assert.calledOnceWithExactly(adminAppServiceStub.provisionBotService, 'Production bots', 'admin-1');
    });

    it('creates a bot service after action-scoped passkey verification', async () => {
      req.body = { name: 'Production bots' };
      req.userId = 'admin-1';
      req.user = { id: 'admin-1', role: 'admin', type: 'user' } as any;
      req.authType = 'bearer';
      req.sessionLevel = 'baseline';
      req.headers = { 'x-passkey-verification-token': 'passkey-token' } as any;
      assuranceEvaluationServiceStub.evaluate.onFirstCall().returns({
        satisfied: false,
        enabled: true,
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });
      assuranceEvaluationServiceStub.evaluate.onSecondCall().returns({
        satisfied: true,
        enabled: true,
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'phishing_resistant',
        methods: ['passkey'],
        reason: 'met',
      });
      authTokenAppServiceStub.findByTokenHash.resolves({
        id: 'token-1',
        userId: 'admin-1',
        metadata: { requestedAction: 'admin_credential_management' },
      } as any);
      adminAppServiceStub.provisionBotService.resolves({
        service: { id: 'bot-1', name: 'Production bots', type: 'service', servicePurpose: 'bot', status: 'active' },
        apiKey: {
          id: 'key-1', name: 'bot', authorizationMode: 'scoped',
          capabilities: ['bot:exchange-external-user', 'bot:create-link-token', 'bot:create-unlink-token'],
          secret: 'one-time-secret',
        },
      });

      await controller.createBotService(req as any, res as any);

      expect(res.statusCode).to.equal(201);
      sinon.assert.calledOnce(authTokenAppServiceStub.findByTokenHash);
      sinon.assert.calledOnceWithExactly(authTokenAppServiceStub.markUsed, 'token-1', '127.0.0.1', 'unknown');
      sinon.assert.calledOnceWithExactly(adminAppServiceStub.provisionBotService, 'Production bots', 'admin-1');
    });

    it('rejects a reused passkey verification token before credential provisioning', async () => {
      req.body = { name: 'Production bots' };
      req.userId = 'admin-1';
      req.user = { id: 'admin-1', role: 'admin', type: 'user' } as any;
      req.authType = 'bearer';
      req.sessionLevel = 'baseline';
      req.headers = { 'x-passkey-verification-token': 'replayed-token' } as any;
      assuranceEvaluationServiceStub.evaluate.onFirstCall().returns({
        satisfied: false,
        enabled: true,
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'elevated',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });
      assuranceEvaluationServiceStub.evaluate.onSecondCall().returns({
        satisfied: true,
        enabled: true,
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'phishing_resistant',
        methods: ['passkey'],
        reason: 'met',
      });
      authTokenAppServiceStub.findByTokenHash.resolves({
        id: 'token-1',
        userId: 'admin-1',
        metadata: { requestedAction: 'admin_credential_management' },
      } as any);
      authTokenAppServiceStub.markUsed.rejects(new Error('Authentication artifact is no longer active'));

      await controller.createBotService(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.details.reason).to.equal('insufficient_level');
      sinon.assert.notCalled(adminAppServiceStub.provisionBotService);
    });

    it('rejects API-key provisioning before producing a credential', async () => {
      req.body = { name: 'Production bots' };
      req.userId = 'admin-1';
      req.authType = 'apiKey';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['apiKey'],
        reason: 'api_key_disallowed',
      });

      await controller.createBotService(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      sinon.assert.notCalled(adminAppServiceStub.provisionBotService);
    });

    it('rejects API-key rotation before replacing the credential', async () => {
      req.params = { id: 'bot-1' } as any;
      req.body = { keyId: '11111111-1111-4111-8111-111111111111' };
      req.userId = 'admin-1';
      req.authType = 'apiKey';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['apiKey'],
        reason: 'api_key_disallowed',
      });

      await controller.rotateBotServiceKey(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      sinon.assert.notCalled(adminAppServiceStub.rotateBotServiceKey);
    });

    it('rejects weak-session revocation before changing the credential', async () => {
      req.params = { id: 'key-1' } as any;
      req.userId = 'admin-1';
      req.authType = 'bearer';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });

      await controller.revokeApiKey(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      sinon.assert.notCalled(adminAppServiceStub.revokeApiKey);
    });
  });

  describe("createUser", () => {
    it("should return 400 if validation fails", async () => {
      req.body = { email: "not-an-email", role: "admin", provider: "email", name: "Test", type: 'user' } as unknown as CreateUserDto;
      req.userId = "admin1";
      await controller.createUser(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.instanceOf(ZodError);
    });

    it("should return 401 if userId is missing", async () => {
      req.body = { email: "test@email.com", role: "admin", provider: "email", name: "Test", type: 'user' } as CreateUserDto;
      req.userId = undefined;
      await controller.createUser(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal("Unauthorized: Missing userId");
    });

    it("should return 400 if role is owner", async () => {
      req.body = {
        email: "test@email.com",
        role: "owner",
        provider: "email",
        name: "Test",
        type: 'user'
      } as CreateUserDto;
      req.userId = "admin1";
      await controller.createUser(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getSend).to.equal("Cannot create user with owner role");
    });

    it("should create user and return 201", async () => {
      req.body = { email: "test@email.com", role: "admin", provider: "email", name: "Test", type: 'user' } as CreateUserDto;
      req.userId = "admin1";
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.createUser.resolves();

      await controller.createUser(req as any, res as any);

      expect(adminAppServiceStub.createUser.calledOnceWith({
        email: "test@email.com",
        role: "admin",
        provider: "email",
        name: "Test",
        createdBy: "admin1",
        type: 'user',
        servicePurpose: undefined,
      })).to.equal(true);
      expect(res.statusCode).to.equal(201);
      expect(res._getSend).to.equal("User created successfully");
    });

    it("should handle errors and return 500", async () => {
      req.body = { email: "test@email.com", role: "admin", provider: "email", name: "Test", type: 'user' } as CreateUserDto;
      req.userId = "admin1";
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.createUser.rejects(new Error("fail"));

      await controller.createUser(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Internal Server Error");
    });

    it('should return 403 when creating a privileged user without phishing-resistant assurance', async () => {
      req.body = { email: 'test@email.com', role: 'admin', provider: 'email', name: 'Test', type: 'user' } as CreateUserDto;
      req.userId = 'admin1';
      req.authType = 'bearer';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_role_change',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });

      await controller.createUser(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('Additional verification is required before assigning a privileged role.');
      sinon.assert.notCalled(adminAppServiceStub.createUser);
    });
  });

  describe('account access recovery approvals', () => {
    it('lists pending recovery approvals when assurance is satisfied', async () => {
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
      ];
      req.userId = 'owner1';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.listPendingAccountAccessRecoveryApprovals.resolves(requests as any);

      await controller.listPendingAccountAccessRecoveryApprovals(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.equal(requests);
      sinon.assert.calledOnceWithExactly(adminAppServiceStub.listPendingAccountAccessRecoveryApprovals, 'owner1');
    });

    it('returns 403 when listing approvals without required assurance', async () => {
      req.userId = 'owner1';
      req.authType = 'bearer';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_account_access_recovery_approval',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });

      await controller.listPendingAccountAccessRecoveryApprovals(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('A phishing-resistant session is required before reviewing privileged recovery requests.');
      sinon.assert.notCalled(adminAppServiceStub.listPendingAccountAccessRecoveryApprovals);
    });

    it('accepts a valid passkey verification token when listing approvals from a non-phishing-resistant session', async () => {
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
      ];
      req.userId = 'owner1';
      req.user = { role: 'owner', type: 'user' } as any;
      req.authType = 'bearer';
      req.authIssuedAt = new Date(Date.now() - (60 * 60 * 1000));
      req.headers = { 'x-passkey-verification-token': 'passkey-token' } as any;
      assuranceEvaluationServiceStub.evaluate.onFirstCall().returns({
        satisfied: false,
        enabled: true,
        action: 'admin_account_access_recovery_approval',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });
      assuranceEvaluationServiceStub.evaluate.onSecondCall().returns({
        satisfied: true,
        enabled: true,
        action: 'admin_account_access_recovery_approval',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'phishing_resistant',
        methods: ['passkey'],
        reason: 'met',
      });
      authTokenAppServiceStub.findByTokenHash.resolves({
        id: 'token-1',
        userId: 'owner1',
        metadata: { requestedAction: 'admin_account_access_recovery_approval' },
      } as any);
      adminAppServiceStub.listPendingAccountAccessRecoveryApprovals.resolves(requests as any);

      await controller.listPendingAccountAccessRecoveryApprovals(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.equal(requests);
      sinon.assert.calledOnce(authTokenAppServiceStub.findByTokenHash);
      sinon.assert.calledOnceWithExactly(authTokenAppServiceStub.markUsed, 'token-1', '127.0.0.1', 'unknown');
    });

    it('approves a recovery request when assurance is satisfied', async () => {
      req.params = { id: 'recovery-1' } as any;
      req.userId = 'owner1';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      req.headers = { 'user-agent': 'test-agent' } as any;
      req.ip = '1.2.3.4';
      adminAppServiceStub.approveAccountAccessRecoveryRequest.resolves();

      await controller.approveAccountAccessRecoveryRequest(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('Recovery request approved successfully');
      sinon.assert.calledOnceWithExactly(
        adminAppServiceStub.approveAccountAccessRecoveryRequest,
        'recovery-1',
        'owner1',
        '1.2.3.4',
        'test-agent'
      );
    });

    it('accepts a valid passkey verification token when approving from a non-phishing-resistant session', async () => {
      req.params = { id: 'recovery-1' } as any;
      req.userId = 'owner1';
      req.user = { role: 'owner', type: 'user' } as any;
      req.authType = 'bearer';
      req.authIssuedAt = new Date(Date.now() - (60 * 60 * 1000));
      req.headers = {
        'user-agent': 'test-agent',
        'x-passkey-verification-token': 'passkey-token',
      } as any;
      req.ip = '1.2.3.4';
      assuranceEvaluationServiceStub.evaluate.onFirstCall().returns({
        satisfied: false,
        enabled: true,
        action: 'admin_account_access_recovery_approval',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });
      assuranceEvaluationServiceStub.evaluate.onSecondCall().returns({
        satisfied: true,
        enabled: true,
        action: 'admin_account_access_recovery_approval',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'phishing_resistant',
        methods: ['passkey'],
        reason: 'met',
      });
      authTokenAppServiceStub.findByTokenHash.resolves({
        id: 'token-1',
        userId: 'owner1',
        metadata: { requestedAction: 'admin_account_access_recovery_approval' },
      } as any);
      adminAppServiceStub.approveAccountAccessRecoveryRequest.resolves();

      await controller.approveAccountAccessRecoveryRequest(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnce(authTokenAppServiceStub.findByTokenHash);
      sinon.assert.calledOnceWithExactly(authTokenAppServiceStub.markUsed, 'token-1', '1.2.3.4', 'test-agent');
      sinon.assert.calledOnceWithExactly(
        adminAppServiceStub.approveAccountAccessRecoveryRequest,
        'recovery-1',
        'owner1',
        '1.2.3.4',
        'test-agent',
      );
    });

    it('rejects a recovery request with a reason when assurance is satisfied', async () => {
      req.params = { id: 'recovery-1' } as any;
      req.body = { reason: 'identity mismatch' };
      req.userId = 'owner1';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      req.headers = { 'user-agent': 'test-agent' } as any;
      req.ip = '1.2.3.4';
      adminAppServiceStub.rejectAccountAccessRecoveryRequest.resolves();

      await controller.rejectAccountAccessRecoveryRequest(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.equal('Recovery request rejected successfully');
      sinon.assert.calledOnceWithExactly(
        adminAppServiceStub.rejectAccountAccessRecoveryRequest,
        'recovery-1',
        'owner1',
        'identity mismatch',
        '1.2.3.4',
        'test-agent'
      );
    });

    it('returns 400 for an invalid rejection payload', async () => {
      req.params = { id: 'recovery-1' } as any;
      req.body = { reason: 'x'.repeat(301) };

      await controller.rejectAccountAccessRecoveryRequest(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      sinon.assert.notCalled(adminAppServiceStub.rejectAccountAccessRecoveryRequest);
    });
  });

  describe("resolveExternalUser", () => {
    it("should return 400 if validation fails", async () => {
      req.body = { provider: 123, providerUserId: "pid", username: "uname" } as unknown as ResolveExternalUserRequestDto;
      await controller.resolveExternalUser(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.instanceOf(ZodError);
    });

    it("should return 200 and found user", async () => {
      req.body = { provider: "email", providerUserId: "pid", username: "uname" } as ResolveExternalUserRequestDto;
      const foundUser: User = {
        id: "u1",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "admin",
        type: "user"
      };
      adminAppServiceStub.resolveExternalUser.resolves(foundUser);

      await controller.resolveExternalUser(req as any, res as any);

      expect(adminAppServiceStub.resolveExternalUser.calledOnceWith("email", "pid", "uname")).to.equal(true);
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal(foundUser);
    });

    it("should handle errors and return 500", async () => {
      req.body = { provider: "email", providerUserId: "pid", username: "uname" } as ResolveExternalUserRequestDto;
      adminAppServiceStub.resolveExternalUser.rejects(new Error("fail"));

      await controller.resolveExternalUser(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Internal Server Error");
    });
  });

  describe("lookupExternalUser", () => {
    it("should return 400 if validation fails", async () => {
      req.body = { provider: 123, providerUserId: "pid" };

      await controller.lookupExternalUser(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.instanceOf(ZodError);
    });

    it("should return 200 and linked result", async () => {
      req.body = { provider: "discord", providerUserId: "pid" };
      adminAppServiceStub.lookupExternalUser.resolves({ linked: true, user: { id: "u1" } });

      await controller.lookupExternalUser(req as any, res as any);

      expect(adminAppServiceStub.lookupExternalUser.calledOnceWith("discord", "pid")).to.equal(true);
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal({ linked: true, user: { id: "u1" } });
    });

    it("should handle errors and return 500", async () => {
      req.body = { provider: "discord", providerUserId: "pid" };
      adminAppServiceStub.lookupExternalUser.rejects(new Error("fail"));

      await controller.lookupExternalUser(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Internal Server Error");
    });
  });

  describe("deleteUser", () => {
    it("should return 403 if user is not admin or owner", async () => {
      req.user = { id: "u1", role: "user" };
      req.params = { id: "u2" };
      await controller.deleteUser(req as any, res as any);
      expect(res.statusCode).to.equal(403);
      expect(res._getSend).to.equal("Forbidden");
    });

    it("should delete user and return 200", async () => {
      req.user = { id: "admin1", role: "admin" };
      req.userId = 'admin1';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      req.params = { id: "u2" };
      adminAppServiceStub.deleteUser.resolves();

      await controller.deleteUser(req as any, res as any);

      expect(adminAppServiceStub.deleteUser.calledOnceWith("u2", req.user)).to.equal(true);
      expect(res.statusCode).to.equal(200);
      expect(res._getSend).to.equal("User deleted successfully");
    });

    it('should return 403 when user deletion assurance is not satisfied', async () => {
      req.user = { id: 'admin1', role: 'admin' };
      req.userId = 'admin1';
      req.authType = 'bearer';
      req.params = { id: 'u2' };
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_user_deletion',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });

      await controller.deleteUser(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('A phishing-resistant session is required before deleting a user.');
      sinon.assert.notCalled(adminAppServiceStub.deleteUser);
    });

    it('should delete a user after action-scoped passkey verification', async () => {
      req.user = { id: 'admin1', role: 'admin', type: 'user' } as any;
      req.userId = 'admin1';
      req.authType = 'bearer';
      req.sessionLevel = 'baseline';
      req.params = { id: 'u2' };
      req.headers = { 'x-passkey-verification-token': 'passkey-token' } as any;
      assuranceEvaluationServiceStub.evaluate.onFirstCall().returns({
        satisfied: false,
        enabled: true,
        action: 'admin_user_deletion',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });
      assuranceEvaluationServiceStub.evaluate.onSecondCall().returns({
        satisfied: true,
        enabled: true,
        action: 'admin_user_deletion',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'phishing_resistant',
        methods: ['passkey'],
        reason: 'met',
      });
      authTokenAppServiceStub.findByTokenHash.resolves({
        id: 'token-1',
        userId: 'admin1',
        metadata: { requestedAction: 'admin_user_deletion' },
      } as any);
      adminAppServiceStub.deleteUser.resolves();

      await controller.deleteUser(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      sinon.assert.calledOnce(authTokenAppServiceStub.findByTokenHash);
      sinon.assert.calledOnceWithExactly(adminAppServiceStub.deleteUser, 'u2', req.user);
    });

    it("should handle errors and return 500", async () => {
      req.user = { id: "admin1", role: "admin" };
      req.params = { id: "u2" };
      adminAppServiceStub.deleteUser.rejects(new Error("fail"));

      await controller.deleteUser(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal('Internal Server Error');
    });

    it('returns the typed final-owner conflict', async () => {
      req.user = { id: 'admin1', role: 'admin' };
      req.userId = 'admin1';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      req.params = { id: 'owner-1' };
      adminAppServiceStub.deleteUser.rejects(new AppError(409, 'At least one active owner must remain.', {
        code: 'last_owner_required',
      }));

      await controller.deleteUser(req as any, res as any);

      expect(res.statusCode).to.equal(409);
      expect(res._getJSON.code).to.equal('last_owner_required');
    });
  });

  describe("removeAllowedUser", () => {
    it("should return 400 if validation fails", async () => {
      req.params = { email: "not-an-email" };
      await controller.removeAllowedUser(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.instanceOf(ZodError);
    });

    it("should remove allowed user and return 200", async () => {
      req.params = { email: "test@email.com" };
      req.body = { email: 'different@example.test' };
      req.userId = 'admin1';
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.removeAllowedUser.resolves();

      await controller.removeAllowedUser(req as any, res as any);

      expect(adminAppServiceStub.removeAllowedUser.calledOnceWith("test@email.com")).to.equal(true);
      expect(res.statusCode).to.equal(200);
      expect(res._getSend).to.equal("Allowed user removed");
    });

    it('should return 403 when allowed-user removal assurance is not satisfied', async () => {
      req.params = { email: 'test@email.com' };
      req.userId = 'admin1';
      req.authType = 'bearer';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_allowlist_write',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });

      await controller.removeAllowedUser(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('Additional verification is required before modifying allowed users.');
      sinon.assert.notCalled(adminAppServiceStub.removeAllowedUser);
    });

    it("should handle errors and return 500", async () => {
      req.params = { email: "test@email.com" };
      adminAppServiceStub.removeAllowedUser.rejects(new Error("fail"));

      await controller.removeAllowedUser(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Error removing allowed user");
    });
  });

  describe("addAllowedUser", () => {
    it("should return 400 if validation fails", async () => {
      req.body = { email: "not-an-email" } as unknown as AllowedUserDto;
      req.userId = "admin1";
      await controller.addAllowedUser(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.instanceOf(ZodError);
    });

    it("should return 401 if userId is missing", async () => {
      req.body = { email: "test@email.com" } as AllowedUserDto;
      req.userId = undefined;
      await controller.addAllowedUser(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal("Unauthorized: Missing userId");
    });

    it("should add allowed user and return 201", async () => {
      req.body = { email: "test@email.com" } as AllowedUserDto;
      req.userId = "admin1";
      req.authType = 'bearer';
      req.sessionLevel = 'phishing_resistant';
      adminAppServiceStub.addAllowedUser.resolves();

      await controller.addAllowedUser(req as any, res as any);

      expect(adminAppServiceStub.addAllowedUser.calledOnceWith("test@email.com", "admin1")).to.equal(true);
      expect(res.statusCode).to.equal(201);
      expect(res._getSend).to.equal("Allowed user added");
    });

    it('should return 403 when allowed-user creation assurance is not satisfied', async () => {
      req.body = { email: 'test@email.com' } as AllowedUserDto;
      req.userId = 'admin1';
      req.authType = 'bearer';
      assuranceEvaluationServiceStub.evaluate.returns({
        satisfied: false,
        enabled: true,
        action: 'admin_allowlist_write',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'baseline',
        methods: ['bearer'],
        reason: 'insufficient_level',
      });

      await controller.addAllowedUser(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.equal('Additional verification is required before modifying allowed users.');
      sinon.assert.notCalled(adminAppServiceStub.addAllowedUser);
    });

    it("should handle errors and return 500", async () => {
      req.body = { email: "test@email.com" } as AllowedUserDto;
      req.userId = "admin1";
      adminAppServiceStub.addAllowedUser.rejects(new Error("fail"));

      await controller.addAllowedUser(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Error adding allowed user");
    });
  });

  describe("getAllowedUsers", () => {
    it("should return 200 and allowed users", async () => {
      const allowedUsers: AllowedUser[] = [
        { id: "au1", email: "test@email.com", addedBy: "admin1", addedAt: new Date() }
      ];
      adminAppServiceStub.getAllowedUsers.resolves(allowedUsers);

      await controller.getAllowedUsers(req as any, res as any);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal(allowedUsers);
    });

    it("should handle errors and return 500", async () => {
      adminAppServiceStub.getAllowedUsers.rejects(new Error("fail"));

      await controller.getAllowedUsers(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getSend).to.equal("Error fetching allowed users");
    });
  });
});
