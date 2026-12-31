import { inject, injectable, optional } from "inversify";
import type { MetricsService } from "../../../../../core/domain/ports/metrics/MetricsService.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import type { OAuthToken } from "../../../../../shared/domain/models/OAuthToken.js";
import type { OAuthTokenStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import type {
  GitHubInteractiveCredential,
  GitHubInteractiveCredentialProvider,
  GitHubInteractiveCredentialRequest,
} from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import { GitHubInteractiveCredentialError } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import { IntegrationTypes } from "../../di/types.js";
import { GitHubAppUserAuthorizationService } from "../../../application/services/providers/GitHubAppUserAuthorizationService.js";

@injectable()
export class GitHubInteractiveCredentialProviderImpl implements GitHubInteractiveCredentialProvider {
  constructor(
    @inject(IntegrationTypes.OAuthTokenStore)
    private readonly tokens: OAuthTokenStore,
    @inject(IntegrationTypes.GitHubAppUserAuthorizationService)
    private readonly appUsers: GitHubAppUserAuthorizationService,
    @inject(CoreTypes.MetricsService) @optional()
    private readonly metrics?: MetricsService,
  ) {}

  async resolve(request: GitHubInteractiveCredentialRequest): Promise<GitHubInteractiveCredential> {
    try {
      const credentials = await this.tokens.getTokens(request.userId, "github");
      if (request.installation) return await this.resolvePinned(request, credentials, request.installation);
      const primary = credentials.find(credential => credential.isPrimary);
      if (!primary) throw unavailable("No primary GitHub integration is available");

      if (primary.authType === "oauth") {
        if (!primary.accessToken) throw unavailable("The primary GitHub integration is unavailable");
        if (request.repository) {
          await this.appUsers.requireOAuthRepository(
            primary,
            request.repository.owner,
            request.repository.name,
            request.operation === "write",
          );
        }
        const resolved = Object.freeze({
          token: primary.accessToken,
          expiresAt: primary.expiresAt,
          strategy: "oauth" as const,
          ...(request.includeIdentity
            ? { identity: await this.resolveIdentity(primary) }
            : {}),
        });
        this.record("oauth", "success");
        return resolved;
      }

      if (primary.authType === "app_installation") {
        const userCredential = await this.appUsers.requireLinkedAuthorization(request.userId, primary);
        if (request.repository) {
          await this.appUsers.requireRepository(
            userCredential,
            primary.providerAccountId,
            request.repository.owner,
            request.repository.name,
            request.operation === "write",
          );
        }
        const resolved = Object.freeze({
          token: userCredential.accessToken!,
          expiresAt: userCredential.expiresAt,
          strategy: "github_app_user" as const,
          ...(request.operation === "list" ? { installationId: primary.providerAccountId } : {}),
          ...(request.includeIdentity
            ? { identity: await this.resolveIdentity(userCredential) }
            : {}),
        });
        this.record("github_app_user", "success");
        return resolved;
      }

      throw unavailable("The primary GitHub integration cannot authorize user execution");
    } catch (error) {
      const failure = error instanceof GitHubInteractiveCredentialError
        ? error
        : unavailable("GitHub user authorization is temporarily unavailable", error);
      this.record("unknown", failure.code);
      throw failure;
    }
  }

  private async resolvePinned(
    request: GitHubInteractiveCredentialRequest,
    credentials: readonly OAuthToken[],
    installation: NonNullable<GitHubInteractiveCredentialRequest["installation"]>,
  ): Promise<GitHubInteractiveCredential> {
    const link = credentials.find(
      item => item.authType === "app_installation" && item.providerAccountId === installation.id,
    );
    if (!link) {
      throw new GitHubInteractiveCredentialError("installation_unavailable", "Link the selected GitHub installation");
    }
    const credential = await this.appUsers.requireLinkedAuthorization(request.userId, link);
    if (request.repository) {
      const repo = await this.appUsers.requireRepository(
        credential,
        installation.id,
        request.repository.owner,
        request.repository.name,
        request.operation === "write",
      );
      if (repo.id !== installation.repositoryId) {
        throw new GitHubInteractiveCredentialError("repository_denied", "GitHub repository identity changed");
      }
    }
    const identity = request.includeIdentity ? await this.resolveIdentity(credential) : undefined;
    this.record("github_app_user", "success");
    return {
      strategy: "github_app_user",
      ...(identity ? { identity } : {}),
      token: credential.accessToken!,
      expiresAt: credential.expiresAt,
      grantIdentity: JSON.stringify([
        link.id,
        installation.id,
        installation.repositoryId,
        credential.id,
        credential.providerAccountId,
      ]),
    };
  }

  private record(strategy: string, outcome: string): void {
    this.metrics?.incrementCounter("github_interactive_credential_total", 1, { strategy, outcome });
  }

  private async resolveIdentity(credential: Parameters<GitHubAppUserAuthorizationService["requireIdentity"]>[0]) {
    const identity = await this.appUsers.requireIdentity(credential);
    return Object.freeze({ id: identity.id, login: identity.login });
  }
}

function unavailable(message: string, cause?: unknown): GitHubInteractiveCredentialError {
  return new GitHubInteractiveCredentialError(
    "credential_unavailable",
    message,
    { cause: cause instanceof Error ? cause : undefined },
  );
}
