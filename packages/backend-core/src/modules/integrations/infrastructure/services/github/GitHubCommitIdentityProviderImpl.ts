import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { GitHubInteractiveCredentialError } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import type {
  GitHubCommitIdentity,
  GitHubCommitIdentityProvider,
  GitHubCommitIdentityRequest,
} from "../../../../../shared/integrations/github/GitHubCommitIdentityProvider.js";
import { IntegrationTypes } from "../../di/types.js";
import type { GitHubUserAccessGateway, GitHubUserIdentity } from "../../../application/ports/providers/GitHubUserAccessGateway.js";
import { GitHubUserAccessDeniedError, GitHubUserAuthorizationRejectedError } from "../../../application/ports/providers/GitHubUserAccessGateway.js";
import type { GitHubInteractiveCredentialProvider } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";

const BOT_CACHE_TTL_MS = 15 * 60 * 1000;

@injectable()
export class GitHubCommitIdentityProviderImpl implements GitHubCommitIdentityProvider {
  private cachedBot?: { readonly expiresAt: number; readonly identity: GitHubUserIdentity };

  constructor(
    @inject(IntegrationTypes.GitHubInteractiveCredentialProvider)
    private readonly credentials: GitHubInteractiveCredentialProvider,
    @inject(IntegrationTypes.GitHubUserAccessGateway)
    private readonly github: GitHubUserAccessGateway,
    @inject(CoreTypes.ConfigService)
    private readonly config: ConfigService,
  ) {}

  async resolve(request: GitHubCommitIdentityRequest): Promise<GitHubCommitIdentity> {
    const credential = await this.credentials.resolve({
      userId: request.userId,
      repository: request.repository,
      operation: "write",
      includeIdentity: true,
    });
    try {
      const human = credential.identity;
      if (!human) throw invalidIdentity();
      const appSlug = this.config.getOptionalString("integrations.github.app.appSlug")?.trim();
      if (!appSlug) throw unavailable("The configured GitHub App identity is unavailable");
      const bot = await this.resolveBot(credential.token, appSlug);
      return Object.freeze({
        app: Object.freeze({
          name: bot.login,
          email: `${bot.id}+${bot.login}@users.noreply.github.com`,
        }),
        human: Object.freeze({
          name: human.login,
          email: `${human.id}+${human.login}@users.noreply.github.com`,
        }),
      });
    } catch (error) {
      if (error instanceof GitHubInteractiveCredentialError) throw error;
      if (error instanceof GitHubUserAuthorizationRejectedError) {
        throw new GitHubInteractiveCredentialError(
          "authorization_required",
          "GitHub user authorization must be renewed",
          { cause: error },
        );
      }
      if (error instanceof GitHubUserAccessDeniedError) {
        throw new GitHubInteractiveCredentialError(
          "repository_denied",
          "GitHub denied access for the connected user authorization",
          { cause: error },
        );
      }
      throw unavailable(
        "GitHub commit identity is temporarily unavailable",
        error,
      );
    }
  }

  private async resolveBot(accessToken: string, appSlug: string): Promise<GitHubUserIdentity> {
    if (this.cachedBot && this.cachedBot.expiresAt > Date.now()) return this.cachedBot.identity;
    const expectedLogin = `${appSlug}[bot]`;
    const bot = await this.github.getUser(accessToken, expectedLogin);
    if (!bot || bot.type !== "Bot" || bot.login.toLowerCase() !== expectedLogin.toLowerCase()) {
      throw invalidIdentity();
    }
    this.cachedBot = { expiresAt: Date.now() + BOT_CACHE_TTL_MS, identity: bot };
    return bot;
  }
}

function invalidIdentity(): GitHubInteractiveCredentialError {
  return unavailable("The configured GitHub App identity is invalid");
}

function unavailable(message: string, cause?: unknown): GitHubInteractiveCredentialError {
  return new GitHubInteractiveCredentialError(
    "credential_unavailable",
    message,
    { cause: cause instanceof Error ? cause : undefined },
  );
}
