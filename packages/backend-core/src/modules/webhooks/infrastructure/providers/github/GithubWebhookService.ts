import { inject, injectable } from "inversify";
import { OAuthTokenStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { IntegrationTypes } from "../../../../integrations/infrastructure/di/types.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { GithubAppInstallationAppService } from "../../../../integrations/application/services/providers/GithubAppInstallationAppService.js";

@injectable()
export class GithubWebhookService {
  constructor(
    @inject(IntegrationTypes.OAuthTokenStore) private readonly tokenStore: OAuthTokenStore,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(IntegrationTypes.GithubAppInstallationAppService)
    private readonly installations: GithubAppInstallationAppService,
  ) { }

  async handleEvent(event: string, payload: any): Promise<void> {
    if (event === "installation" && payload.action === "deleted") {
      const installationId = payload.installation.id;
      this.loggerService.info("GitHub App installation lifecycle updated", {
        action: "deleted",
        outcome: "applied",
      });
      await this.installations.updateStatus("interactive", installationId.toString(), "deleted", eventTime(payload));
      await this.tokenStore.deleteTokensByProviderAccountIdOrUsername(
        "github",
        installationId.toString(),
        undefined,
        "app_installation",
      );
      return;
    }

    if (event === "installation" && (payload.action === "suspend" || payload.action === "unsuspend")) {
      const installationId = payload.installation.id.toString();
      await this.installations.updateStatus(
        "interactive",
        installationId,
        payload.action === "suspend" ? "suspended" : "active",
        eventTime(payload),
      );
      return;
    }

    if (event === "github_app_authorization" && payload.action === "revoked") {
      const githubUsername = payload.sender?.login;
      const githubUserId = payload.sender?.id?.toString();
      this.loggerService.info("GitHub App user authorization revoked", {
        action: "revoked",
        outcome: "applied",
      });

      // Remove app_oauth credential for this user
      // For now,the backend only supports one GitHub app configuration
      // so we don't need to check which app, just remove the app_oauth credential
      // for the user

      await this.tokenStore.deleteTokensByProviderAccountIdOrUsername(
        "github",
        githubUserId,
        githubUsername,
        "app_oauth"
      );

      // Note: no need to remove app_installation because it will be removed if installation.deleted
      // event is received

      return;
    }

    if (event === "installation" && payload.action === "new_permissions_accepted") {
      const installationId = payload.installation.id?.toString();
      const accountType = payload.installation.account?.type;
      const permissions = payload.installation.permissions;
      this.loggerService.info("GitHub App installation lifecycle updated", {
        action: "permissions_changed",
        outcome: "applied",
      });

      // Update metadata for this installation
      await this.tokenStore.updateMetadataByProviderAccountId(
        "github",
        installationId,
        {
          accountType,
          permissions,
          installationId
        }
      );
      return;
    }

    if (event === "installation_target" && payload.action === "renamed") {
      const installationId = payload.installation.id?.toString();
      const newAccountLogin = payload.account?.login;
      const accountType = payload.account?.type;
      this.loggerService.info("GitHub App installation lifecycle updated", {
        action: "renamed",
        outcome: "applied",
      });
      await this.tokenStore.updateProviderAccountUsername(
        "github",
        installationId,
        newAccountLogin
      );

      // Update metadata for this installation as well since account login is stored there too
      await this.tokenStore.updateMetadataByProviderAccountId(
        "github",
        installationId,
        {
          accountType,
          installationId,
          accountLogin: newAccountLogin
        }
      );
      return;
    }

    this.loggerService.warn(`Unhandled GitHub event: ${event} ${payload.action}`);
  }
}

function eventTime(payload: any): Date {
  const value = payload.installation?.updated_at
    ?? payload.installation?.suspended_at
    ?? payload.installation?.created_at;
  const parsed = value ? new Date(value) : new Date();
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}
