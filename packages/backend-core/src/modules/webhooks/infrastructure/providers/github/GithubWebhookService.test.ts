import sinon from "sinon";
import { GithubWebhookService } from "./GithubWebhookService.js";
import { OAuthTokenStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { OAuthTokenAppService } from "../../../../integrations/application/services/oauth/OAuthTokenAppService.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { GithubAppInstallationAppService } from "../../../../integrations/application/services/providers/GithubAppInstallationAppService.js";

describe("GithubWebhookService", () => {
  let tokenStore: sinon.SinonStubbedInstance<OAuthTokenStore>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let service: GithubWebhookService;
  let installations: sinon.SinonStubbedInstance<GithubAppInstallationAppService>;

  beforeEach(() => {
    tokenStore = sinon.createStubInstance<OAuthTokenStore>(OAuthTokenAppService);
    loggerService = sinon.createStubInstance<LoggerService>(WinstonLoggerService);
    installations = sinon.createStubInstance(GithubAppInstallationAppService);
    service = new GithubWebhookService(tokenStore, loggerService, installations);
  });

  describe("handleEvent", () => {
    it("should handle installation.deleted", async () => {
      const payload = { action: "deleted", installation: { id: 123 } };
      await service.handleEvent("installation", payload);
      sinon.assert.calledWith(loggerService.info, "GitHub App installation lifecycle updated", {
        action: "deleted",
        outcome: "applied",
      });
      sinon.assert.calledWith(installations.updateStatus, "interactive", "123", "deleted", sinon.match.date);
      sinon.assert.calledWith(
        tokenStore.deleteTokensByProviderAccountIdOrUsername,
        "github",
        "123",
        undefined,
        "app_installation",
      );
    });

    it("should handle github_app_authorization.revoked", async () => {
      const payload = { action: "revoked", sender: { login: "octocat", id: 456 } };
      await service.handleEvent("github_app_authorization", payload);
      sinon.assert.calledWith(loggerService.info, "GitHub App user authorization revoked", {
        action: "revoked",
        outcome: "applied",
      });
      sinon.assert.calledWith(
        tokenStore.deleteTokensByProviderAccountIdOrUsername,
        "github",
        "456",
        "octocat",
        "app_oauth"
      );
    });

    it("should handle installation.new_permissions_accepted", async () => {
      const payload = {
        action: "new_permissions_accepted",
        installation: {
          id: 789,
          account: { type: "User" },
          permissions: { issues: "write" }
        }
      };
      await service.handleEvent("installation", payload);
      sinon.assert.calledWith(
        loggerService.info,
        "GitHub App installation lifecycle updated",
        { action: "permissions_changed", outcome: "applied" },
      );
      sinon.assert.calledWith(
        tokenStore.updateMetadataByProviderAccountId,
        "github",
        "789",
        {
          accountType: "User",
          permissions: { issues: "write" },
          installationId: "789"
        }
      );
    });

    it("should handle installation_target.renamed", async () => {
      const payload = {
        action: "renamed",
        installation: { id: 321 },
        account: { login: "newlogin", type: "Org" }
      };
      await service.handleEvent("installation_target", payload);
      sinon.assert.calledWith(
        loggerService.info,
        "GitHub App installation lifecycle updated",
        { action: "renamed", outcome: "applied" },
      );
      sinon.assert.calledWith(
        tokenStore.updateProviderAccountUsername,
        "github",
        "321",
        "newlogin"
      );
      sinon.assert.calledWith(
        tokenStore.updateMetadataByProviderAccountId,
        "github",
        "321",
        {
          accountType: "Org",
          installationId: "321",
          accountLogin: "newlogin"
        }
      );
    });

    it("should warn on unhandled event", async () => {
      const payload = { action: "unknown" };
      await service.handleEvent("foo", payload);
      sinon.assert.calledWith(loggerService.warn, "Unhandled GitHub event: foo unknown");
    });
  });
});
