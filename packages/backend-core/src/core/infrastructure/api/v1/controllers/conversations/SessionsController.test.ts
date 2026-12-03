import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { SessionsController } from "./SessionsController.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { LocalAgentToolService } from "../../../../ai/tools/implementations/localagent/LocalAgentToolService.js";
import { TokenService } from "../../../../../../shared/interfaces/TokenService.js";
import { BearerTokenInfo } from "../../../../../../shared/types/authTypes.js";
import { VerifyLocalAgentSessionRequestSchema } from "../../requests/sessions/VerifyLocalAgentSessionRequestSchema.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { ConnectedDeviceCredentialAuthService } from "../../../../../../shared/application/services/devices/ConnectedDeviceCredentialAuthService.js";
import type { UserService } from '../../../../../../modules/user/domain/services/UserService.js';

describe("SessionsController", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerStub: sinon.SinonStubbedInstance<LoggerService>;
  let localAgentToolServiceStub: sinon.SinonStubbedInstance<LocalAgentToolService>;
  let tokenServiceStub: sinon.SinonStubbedInstance<TokenService>;
  let userServiceStub: sinon.SinonStubbedInstance<UserService>;
  let deviceCredentialAuthService: sinon.SinonStubbedInstance<ConnectedDeviceCredentialAuthService>;
  let controller: SessionsController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    localAgentToolServiceStub = sandbox.createStubInstance<LocalAgentToolService>(LocalAgentToolService);
    localAgentToolServiceStub.toSessionView.callsFake((record: any) => {
      const { userId: _userId, ...view } = record;
      return view;
    });
    tokenServiceStub = {
      generateBearerToken: sandbox.stub(),
      generateAccessToken: sandbox.stub(),
      verifyToken: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<TokenService>;
    deviceCredentialAuthService = {
      authenticateDeviceKey: sandbox.stub(),
    };
    userServiceStub = {
      findByUserId: sandbox.stub().resolves({
        id: 'user123',
        type: 'user',
        status: 'active',
        role: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
        authSessionVersion: 0,
      }),
    } as unknown as sinon.SinonStubbedInstance<UserService>;

    controller = new SessionsController(
      loggerStub,
      localAgentToolServiceStub,
      tokenServiceStub,
      userServiceStub,
      deviceCredentialAuthService,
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
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("verifySession", () => {
    it("should return 400 if request body is invalid", async () => {
      req.body = {}; // missing sessionId
      await controller.verifyLocalAgentSession(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.not.be.undefined;
    });

    it("should return 404 if session is invalid", async () => {
      req.userId = "user123";
      req.body = { sessionId: "abc" };
      // Simulate schema validation success
      sinon.stub(VerifyLocalAgentSessionRequestSchema, "safeParse").returns({ success: true, data: req.body } as any);
      localAgentToolServiceStub.verifySession.resolves("");
      await controller.verifyLocalAgentSession(req as any, res as any);
      expect(res.statusCode).to.equal(404);
      expect(res._getJSON.message).to.equal("Invalid local agent session ID");
      (VerifyLocalAgentSessionRequestSchema.safeParse as any).restore?.();
    });

    it("should return bearer token if session is valid", async () => {
      req.userId = "user123";
      req.body = { sessionId: "abc" };
      sinon.stub(VerifyLocalAgentSessionRequestSchema, "safeParse").returns({ success: true, data: req.body } as any);
      localAgentToolServiceStub.verifySession.resolves("user123");
      localAgentToolServiceStub.getSessionById.returns({ sessionId: "abc", userId: "user123" } as any);
      const token: BearerTokenInfo = {
        token: "token123",
        type: "bearer",
        expiresAt: new Date(),
        issuedAt: new Date()
      };
      tokenServiceStub.generateBearerToken.returns(token);

      await controller.verifyLocalAgentSession(req as any, res as any);

      expect(res._getJSON.type).to.equal("bearer");
      expect(res._getJSON.access_token).to.equal("token123");
      expect(res._getJSON.expires_in).to.equal(600);
      sinon.assert.calledOnceWithMatch(tokenServiceStub.generateBearerToken, {
        sub: "user123",
        aud: "gaia.local_agent",
        scope: "local_agent.connect",
        token_use: "local_agent",
        local_agent_session_id: "abc",
      }, 600);
      (VerifyLocalAgentSessionRequestSchema.safeParse as any).restore?.();
    });

    it("should return 403 if the session belongs to another user", async () => {
      req.userId = "user123";
      req.body = { sessionId: "abc" };
      sinon.stub(VerifyLocalAgentSessionRequestSchema, "safeParse").returns({ success: true, data: req.body } as any);
      localAgentToolServiceStub.verifySession.resolves("user456");

      await controller.verifyLocalAgentSession(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.message).to.equal("Local agent session does not belong to the authenticated user");
      sinon.assert.notCalled(tokenServiceStub.generateBearerToken);
      (VerifyLocalAgentSessionRequestSchema.safeParse as any).restore?.();
    });

    it("should verify a device-key-created session for the same device", async () => {
      req.headers.authorization = "Bearer gdk_abcd1234_secret";
      req.body = { sessionId: "abc" };
      sinon.stub(VerifyLocalAgentSessionRequestSchema, "safeParse").returns({ success: true, data: req.body } as any);
      deviceCredentialAuthService.authenticateDeviceKey.resolves({
        userId: "user123",
        deviceId: "device-1",
        keyPrefix: "gdk_abcd1234",
      });
      localAgentToolServiceStub.verifySession.resolves("user123");
      localAgentToolServiceStub.getSessionById.returns({
        sessionId: "abc",
        userId: "user123",
        deviceId: "device-1",
      } as any);
      tokenServiceStub.generateBearerToken.returns({
        token: "scoped",
        type: "bearer",
        expiresAt: new Date(),
        issuedAt: new Date(),
      });

      await controller.verifyLocalAgentSession(req as any, res as any);

      expect(res._getJSON.access_token).to.equal("scoped");
      sinon.assert.calledWithMatch(tokenServiceStub.generateBearerToken, {
        connected_device_id: "device-1",
      });
      (VerifyLocalAgentSessionRequestSchema.safeParse as any).restore?.();
    });

    it("should reject a device key verifying a session for another device", async () => {
      req.headers.authorization = "Bearer gdk_abcd1234_secret";
      req.body = { sessionId: "abc" };
      sinon.stub(VerifyLocalAgentSessionRequestSchema, "safeParse").returns({ success: true, data: req.body } as any);
      deviceCredentialAuthService.authenticateDeviceKey.resolves({
        userId: "user123",
        deviceId: "device-1",
        keyPrefix: "gdk_abcd1234",
      });
      localAgentToolServiceStub.verifySession.resolves("user123");
      localAgentToolServiceStub.getSessionById.returns({
        sessionId: "abc",
        userId: "user123",
        deviceId: "device-2",
      } as any);

      await controller.verifyLocalAgentSession(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.message).to.equal("Local agent session does not belong to the authenticated device");
      sinon.assert.notCalled(tokenServiceStub.generateBearerToken);
      (VerifyLocalAgentSessionRequestSchema.safeParse as any).restore?.();
    });

    it("should handle errors and log them", async () => {
      req.userId = "user123";
      req.body = { sessionId: "abc" };
      sinon.stub(VerifyLocalAgentSessionRequestSchema, "safeParse").returns({ success: true, data: req.body } as any);
      localAgentToolServiceStub.verifySession.rejects(new Error("fail"));

      await controller.verifyLocalAgentSession(req as any, res as any);

      expect(loggerStub.error.called).to.equal(true);
      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.message).to.match(/Error verifying local agent session ID/);
      (VerifyLocalAgentSessionRequestSchema.safeParse as any).restore?.();
    });

    it("should return 404 when verification rejects an unknown session", async () => {
      req.userId = "user123";
      req.body = { sessionId: "missing" };
      sinon.stub(VerifyLocalAgentSessionRequestSchema, "safeParse").returns({ success: true, data: req.body } as any);
      localAgentToolServiceStub.verifySession.rejects(new Error("No user found for session: missing"));

      await controller.verifyLocalAgentSession(req as any, res as any);

      expect(res.statusCode).to.equal(404);
      expect(res._getJSON.message).to.equal("Invalid local agent session ID");
      (VerifyLocalAgentSessionRequestSchema.safeParse as any).restore?.();
    });
  });

  describe("local agent session lifecycle", () => {
    it("creates a pending local agent session for the authenticated user", async () => {
      req.userId = "user-1";
      req.body = { label: "Desktop", expiresInMinutes: 30 };
      const session = {
        sessionId: "session-1",
        userId: "user-1",
        label: "Desktop",
        status: "pending",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        expiresAt: new Date().toISOString(),
      };
      localAgentToolServiceStub.createSession.resolves(session as any);

      await controller.createLocalAgentSession(req as any, res as any);

      expect(res.statusCode).to.equal(201);
      expect(res._getJSON).to.deep.equal({
        sessionId: "session-1",
        label: "Desktop",
        status: "pending",
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        expiresAt: session.expiresAt,
      });
      expect(res._getJSON).to.not.have.property("userId");
      sinon.assert.calledOnceWithMatch(localAgentToolServiceStub.createSession, "user-1", {
        label: "Desktop",
        expiresInMinutes: 30,
      });
    });

    it("creates a device-bound local agent session with a device key", async () => {
      req.headers.authorization = "Bearer gdk_abcd1234_secret";
      req.body = { label: "Workbench Pi" };
      deviceCredentialAuthService.authenticateDeviceKey.resolves({
        userId: "user-1",
        deviceId: "device-1",
        keyPrefix: "gdk_abcd1234",
      });
      const session = {
        sessionId: "session-1",
        userId: "user-1",
        deviceId: "device-1",
        label: "Workbench Pi",
        status: "pending",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        expiresAt: new Date().toISOString(),
      };
      localAgentToolServiceStub.createSession.resolves(session as any);

      await controller.createLocalAgentSession(req as any, res as any);

      expect(res.statusCode).to.equal(201);
      sinon.assert.calledOnceWithMatch(localAgentToolServiceStub.createSession, "user-1", {
        label: "Workbench Pi",
        deviceId: "device-1",
      });
      expect(res._getJSON.deviceId).to.equal("device-1");
    });

    it("requires auth to create a local agent session", async () => {
      req.body = {};

      await controller.createLocalAgentSession(req as any, res as any);

      expect(res.statusCode).to.equal(401);
      expect(localAgentToolServiceStub.createSession.called).to.equal(false);
    });

    it("lists local agent sessions for the authenticated user", async () => {
      req.userId = "user-1";
      localAgentToolServiceStub.listSessionViews.resolves([{ sessionId: "session-1" }] as any);

      await controller.listLocalAgentSessions(req as any, res as any);

      expect(res._getJSON.sessions).to.deep.equal([{ sessionId: "session-1" }]);
      expect(localAgentToolServiceStub.listSessionViews.calledOnceWith("user-1")).to.equal(true);
    });

    it("gets a local agent session for the authenticated user", async () => {
      req.userId = "user-1";
      req.params = { sessionId: "session-1" };
      localAgentToolServiceStub.getSessionView.resolves({ sessionId: "session-1", status: "connected" } as any);

      await controller.getLocalAgentSession(req as any, res as any);

      expect(res._getJSON).to.deep.equal({ sessionId: "session-1", status: "connected" });
      expect(localAgentToolServiceStub.getSessionView.calledOnceWith("user-1", "session-1")).to.equal(true);
    });
  });
});
