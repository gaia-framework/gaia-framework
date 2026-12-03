import { expect } from "chai";
import sinon from "sinon";
import { IntegrationAppServiceImpl } from "./IntegrationAppServiceImpl.js";
import { OAuthTokenStore, OAuthTempStateStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { EmailService } from "../../../../../core/domain/ports/services/EmailService.js";
import { UserService } from "../../../../user/domain/services/UserService.js";
import { IntegrationCredential } from "../../../../../shared/domain/models/OAuthToken.js";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { User } from "../../../../user/domain/models/User.js";
import { OAuthTempStateAppService } from "../oauth/OAuthTempStateAppService.js";
import { OAuthTokenAppService } from "../oauth/OAuthTokenAppService.js";
import { EmailServiceImpl } from "../../../../../core/infrastructure/services/email/EmailServiceImpl.js";
import { UserServiceImpl } from "../../../../user/domain/services/UserServiceImpl.js";
import { NotificationAppService } from "../../../../../shared/application/services/notifications/NotificationAppService.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";

describe("IntegrationAppServiceImpl", () => {
  let tokenStore: sinon.SinonStubbedInstance<OAuthTokenStore>;
  let tempStateStore: sinon.SinonStubbedInstance<OAuthTempStateStore>;
  let emailService: sinon.SinonStubbedInstance<EmailService>;
  let userService: sinon.SinonStubbedInstance<UserService>;
  let notificationAppService: sinon.SinonStubbedInstance<NotificationAppService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let service: IntegrationAppServiceImpl;
  let sandbox: sinon.SinonSandbox;

  const fakeUser: User = {
    id: "u1",
    type: "user",
    email: "a@b.com",
    status: "active",
    createdAt: new Date(),
    updatedAt: new Date(),
    role: "user"
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    tokenStore = sandbox.createStubInstance(OAuthTokenAppService);
    tempStateStore = sandbox.createStubInstance(OAuthTempStateAppService);
    emailService = sandbox.createStubInstance(EmailServiceImpl);
    userService = sandbox.createStubInstance(UserServiceImpl);
    notificationAppService = {
      createNotification: sandbox.stub().resolves({ id: 'notification-1' } as any),
      listNotifications: sandbox.stub(),
      getNotification: sandbox.stub(),
      updateNotification: sandbox.stub(),
      archiveNotification: sandbox.stub(),
      deleteNotification: sandbox.stub(),
      markNotificationRead: sandbox.stub(),
      markNotificationUnread: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    loggerService = sandbox.createStubInstance(WinstonLoggerService);
    service = new IntegrationAppServiceImpl(tokenStore, tempStateStore, emailService, userService, notificationAppService, loggerService);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("connectIntegration", () => {
    it("should store tokens and send email, delete temp state if provided", async () => {
      tokenStore.getTokens.resolves([]);
      tokenStore.storeTokens.resolves({} as IntegrationCredential);
      tempStateStore.deleteTempState.resolves();
      userService.findByUserId.resolves(fakeUser);
      emailService.sendEmail.resolves();

      await service.connectIntegration(
        "u1",
        "github",
        "accid",
        "accuser",
        { accessToken: "tok", authType: "oauth" },
        "tempkey"
      );
      sinon.assert.calledOnce(tokenStore.storeTokens);
      sinon.assert.calledOnce(tempStateStore.deleteTempState);
      sinon.assert.calledOnce(emailService.sendEmail);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });

    it("should throw if app_installation already exists", async () => {
      tokenStore.getTokens.resolves([
        { authType: "app_installation", providerAccountId: "accid" } as IntegrationCredential
      ]);
      await expect(
        service.connectIntegration(
          "u1",
          "github",
          "accid",
          "accuser",
          { accessToken: "tok", authType: "app_installation" }
        )
      ).to.be.rejectedWith("App installation already exists");
    });

    it("should not delete temp state if not provided", async () => {
      tokenStore.getTokens.resolves([]);
      tokenStore.storeTokens.resolves({} as IntegrationCredential);
      userService.findByUserId.resolves(fakeUser);
      emailService.sendEmail.resolves();

      await service.connectIntegration(
        "u1",
        "github",
        "accid",
        "accuser",
        { accessToken: "tok", authType: "oauth" }
      );
      sinon.assert.calledOnce(tokenStore.storeTokens);
      sinon.assert.notCalled(tempStateStore.deleteTempState);
      sinon.assert.calledOnce(emailService.sendEmail);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });

    it("should not send email if user has no email", async () => {
      const userNoEmail: User = {
        ...fakeUser,
        email: undefined
      };
      tokenStore.getTokens.resolves([]);
      tokenStore.storeTokens.resolves({} as IntegrationCredential);
      userService.findByUserId.resolves(userNoEmail);
      await service.connectIntegration(
        "u1",
        "github",
        "accid",
        "accuser",
        { accessToken: "tok", authType: "oauth" }
      );
      sinon.assert.notCalled(emailService.sendEmail);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });

    it("emits connected side effects only when an idempotent link is newly created", async () => {
      tokenStore.storeTokensIfAbsent.onFirstCall().resolves({
        credential: {} as IntegrationCredential,
        created: true,
      });
      tokenStore.storeTokensIfAbsent.onSecondCall().resolves({
        credential: {} as IntegrationCredential,
        created: false,
      });
      userService.findByUserId.resolves(fakeUser);

      expect(await service.connectIntegrationIfAbsent(
        "u1", "github", "42", "shared-org", { authType: "app_installation" },
      )).to.equal(true);
      expect(await service.connectIntegrationIfAbsent(
        "u1", "github", "42", "shared-org", { authType: "app_installation" },
      )).to.equal(false);

      sinon.assert.calledOnce(emailService.sendEmail);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });
  });

  describe("deleteIntegration", () => {
    it("should delete by username and authType", async () => {
      const tokens: IntegrationCredential[] = [
        { id: "token-1", providerAccountUsername: "accuser", authType: "oauth", providerAccountId: "accid" } as IntegrationCredential
      ];
      tokenStore.findAllByUser.resolves(tokens);
      userService.findByUserId.resolves(fakeUser);
      tokenStore.deleteCredential.resolves();
      emailService.sendEmail.resolves();

      await service.deleteIntegration("u1", "github", "accuser", "oauth");
      sinon.assert.calledOnceWithExactly(
        tokenStore.deleteCredential,
        "u1",
        "token-1"
      );
      sinon.assert.calledOnce(emailService.sendEmail);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });

    it("should throw if no token found for username+authType", async () => {
      tokenStore.findAllByUser.resolves([]);
      await expect(service.deleteIntegration("u1", "github", "accuser", "oauth")).to.be.rejectedWith("No integration found");
    });

    it("should delete all by authType", async () => {
      const tokens: IntegrationCredential[] = [
        { id: "token-1", authType: "oauth", providerAccountId: "accid" } as IntegrationCredential,
        { id: "token-2", authType: "oauth", providerAccountId: "accid2" } as IntegrationCredential
      ];
      tokenStore.findAllByUser.resolves(tokens);
      userService.findByUserId.resolves(fakeUser);
      tokenStore.deleteCredential.resolves();
      emailService.sendEmail.resolves();

      await service.deleteIntegration("u1", "github", undefined, "oauth");
      sinon.assert.calledTwice(tokenStore.deleteCredential);
      sinon.assert.calledWith(tokenStore.deleteCredential, "u1", "token-1");
      sinon.assert.calledWith(tokenStore.deleteCredential, "u1", "token-2");
      sinon.assert.calledOnce(emailService.sendEmail);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });

    it("should throw if no token found for authType", async () => {
      tokenStore.findAllByUser.resolves([]);
      await expect(service.deleteIntegration("u1", "github", undefined, "oauth")).to.be.rejectedWith("No integration found");
    });

    it("should delete all by username", async () => {
      const tokens: IntegrationCredential[] = [
        { id: "token-1", providerAccountUsername: "accuser", providerAccountId: "accid" } as IntegrationCredential,
        { id: "token-2", providerAccountUsername: "accuser", providerAccountId: "accid2" } as IntegrationCredential
      ];
      tokenStore.findAllByUser.resolves(tokens);
      userService.findByUserId.resolves(fakeUser);
      tokenStore.deleteCredential.resolves();
      emailService.sendEmail.resolves();

      await service.deleteIntegration("u1", "github", "accuser");
      sinon.assert.calledTwice(tokenStore.deleteCredential);
      sinon.assert.calledWith(tokenStore.deleteCredential, "u1", "token-1");
      sinon.assert.calledWith(tokenStore.deleteCredential, "u1", "token-2");
      sinon.assert.calledOnce(emailService.sendEmail);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });

    it("should throw if no token found for username", async () => {
      tokenStore.findAllByUser.resolves([]);
      await expect(service.deleteIntegration("u1", "github", "accuser")).to.be.rejectedWith("No integration found");
    });

    it("should delete all for provider", async () => {
      const tokens: IntegrationCredential[] = [
        { id: "token-1", providerAccountId: "accid" } as IntegrationCredential,
        { id: "token-2", providerAccountId: "accid2" } as IntegrationCredential
      ];
      tokenStore.findAllByUser.resolves(tokens);
      userService.findByUserId.resolves(fakeUser);
      tokenStore.deleteCredential.resolves();
      emailService.sendEmail.resolves();

      await service.deleteIntegration("u1", "github");
      sinon.assert.calledTwice(tokenStore.deleteCredential);
      sinon.assert.calledWith(tokenStore.deleteCredential, "u1", "token-1");
      sinon.assert.calledWith(tokenStore.deleteCredential, "u1", "token-2");
      sinon.assert.calledOnce(emailService.sendEmail);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });

    it("should throw if no tokens found for provider", async () => {
      tokenStore.findAllByUser.resolves([]);
      await expect(service.deleteIntegration("u1", "github")).to.be.rejectedWith("No integration found");
    });
  });

  describe("listConnectedIntegrations", () => {
    it("should return integrations mapped from tokens", async () => {
      const tokens: IntegrationCredential[] = [
        {
          provider: "github",
          providerAccountId: "accid",
          providerAccountUsername: "accuser",
          createdAt: new Date(),
          scopes: ["repo"],
          isPrimary: true,
          authType: "oauth",
          metadata: {},
          id: "id1",
          userId: "u1",
          updatedAt: new Date()
        }
      ];
      tokenStore.findAllByUser.resolves(tokens);

      const result = await service.listConnectedIntegrations("u1");
      expect(result.integrations).to.have.length(1);
      expect(result.integrations[0].provider).to.equal("github");
    });
  });

  describe("setPrimaryIntegration", () => {
    it("should set primary integration if tokens found", async () => {
      tokenStore.getTokens.resolves([{ providerAccountId: "accid" } as IntegrationCredential]);
      tokenStore.setPrimaryAccount.resolves();

      await service.setPrimaryIntegration("u1", "github", "accid");
      sinon.assert.calledOnce(tokenStore.setPrimaryAccount);
    });

    it("should throw AppError if no tokens found", async () => {
      tokenStore.getTokens.resolves([]);
      await expect(service.setPrimaryIntegration("u1", "github", "accid")).to.be.rejectedWith(AppError);
    });
  });
});
