import { inject, injectable } from "inversify";
import type { OAuthToken } from "../../../../../shared/domain/models/OAuthToken.js";
import type { OAuthTokenStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { OAuthRefreshRejectedError } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { GitHubInteractiveCredentialError } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import { IntegrationTypes } from "../../../infrastructure/di/types.js";
import type { GitHubUserAccessGateway, GitHubUserInstallation, GitHubUserRepository } from "../../ports/providers/GitHubUserAccessGateway.js";
import type { GitHubUserIdentity } from "../../ports/providers/GitHubUserAccessGateway.js";
import {
  GitHubUserAccessDeniedError,
  GitHubUserAuthorizationRejectedError,
} from "../../ports/providers/GitHubUserAccessGateway.js";
import type { GithubAppInstallationRepository } from "../../../domain/ports/repositories/GithubAppInstallationRepository.js";

const EXPIRY_SKEW_MS = 30_000;

@injectable()
export class GitHubAppUserAuthorizationService {
  constructor(
    @inject(IntegrationTypes.OAuthTokenStore)
    private readonly tokens: OAuthTokenStore,
    @inject(IntegrationTypes.GitHubUserAccessGateway)
    private readonly github: GitHubUserAccessGateway,
    @inject(IntegrationTypes.GithubAppInstallationRepository)
    private readonly installations: GithubAppInstallationRepository,
  ) {}

  async listInstallations(userId: string): Promise<{
    readonly credential: OAuthToken;
    readonly installations: readonly GitHubUserInstallation[];
  }> {
    const credential = await this.requireUsableCredential(userId);
    return {
      credential,
      installations: await this.callAsUser(
        credential,
        () => this.github.listInstallations(credential.accessToken!),
      ),
    };
  }

  async requireLinkedAuthorization(userId: string, link: OAuthToken): Promise<OAuthToken> {
    if (link.authType !== "app_installation" || link.userId !== userId) {
      throw new GitHubInteractiveCredentialError(
        "authorization_required",
        "GitHub user authorization is required for this installation",
      );
    }
    const installation = await this.installations.get("interactive", link.providerAccountId);
    if (installation?.status !== "active") {
      throw new GitHubInteractiveCredentialError(
        "installation_unavailable",
        "The linked GitHub App installation is unavailable",
      );
    }

    const boundCredentialId = stringMetadata(link, "authorizingCredentialId");
    if (boundCredentialId) {
      const credential = await this.requireUsableCredential(userId, boundCredentialId);
      await this.requireInstallationVisible(credential, link.providerAccountId);
      return credential;
    }

    const candidates = (await this.tokens.getTokens(userId, "github"))
      .filter(token => token.authType === "app_oauth");
    const matches: OAuthToken[] = [];
    for (const candidate of candidates) {
      try {
        const usable = await this.requireUsableCredential(userId, candidate.id);
        if (await this.isInstallationVisible(usable, link.providerAccountId)) matches.push(usable);
      } catch (error) {
        if (!(error instanceof GitHubInteractiveCredentialError)
          || error.code !== "authorization_required") {
          throw error;
        }
      }
    }
    if (matches.length !== 1) {
      throw new GitHubInteractiveCredentialError(
        "authorization_required",
        "Reconnect GitHub to authorize this installation for your account",
      );
    }
    const credential = matches[0]!;
    const updated = await this.tokens.updateCredentialMetadata(link, {
      ...link.metadata,
      authorizingCredentialId: credential.id,
      githubUserId: credential.providerAccountId,
      authorizationBoundAt: new Date().toISOString(),
    });
    if (!updated) {
      const current = (await this.tokens.getTokens(userId, "github", link.providerAccountId))
        .find(token => token.id === link.id && token.authType === "app_installation");
      if (stringMetadata(current, "authorizingCredentialId") !== credential.id) {
        throw new GitHubInteractiveCredentialError(
          "authorization_required",
          "GitHub authorization changed while the installation was being linked",
        );
      }
    }
    return credential;
  }

  async requireInstallation(
    userId: string,
    installationId: string,
    credentialId?: string,
  ): Promise<{ readonly credential: OAuthToken; readonly installation: GitHubUserInstallation }> {
    const credential = await this.requireUsableCredential(userId, credentialId);
    const installation = await this.findInstallation(credential, installationId);
    if (!installation) {
      throw new GitHubInteractiveCredentialError(
        "repository_denied",
        "The GitHub App installation is not available to the connected GitHub user",
      );
    }
    return { credential, installation };
  }

  async requireRepository(
    credential: OAuthToken,
    installationId: string,
    owner: string,
    repository: string,
    write: boolean,
  ): Promise<GitHubUserRepository> {
    const repositories = await this.callAsUser(
      credential,
      () => this.github.listInstallationRepositories(credential.accessToken!, installationId),
    );
    const expected = `${owner}/${repository}`.toLowerCase();
    const match = repositories.find(candidate => candidate.fullName.toLowerCase() === expected);
    if (!match || !match.canRead || (write && !match.canWrite)) {
      throw new GitHubInteractiveCredentialError(
        "repository_denied",
        write
          ? "The connected GitHub user does not have write access to this repository"
          : "The connected GitHub user does not have access to this repository",
      );
    }
    return match;
  }

  async requireOAuthRepository(
    credential: OAuthToken,
    owner: string,
    repository: string,
    write: boolean,
  ): Promise<GitHubUserRepository> {
    const match = await this.callAsUser(
      credential,
      () => this.github.getRepository(credential.accessToken!, owner, repository),
    );
    if (!match || !match.canRead || (write && !match.canWrite)) {
      throw new GitHubInteractiveCredentialError(
        "repository_denied",
        write
          ? "The connected GitHub user does not have write access to this repository"
          : "The connected GitHub user does not have access to this repository",
      );
    }
    return match;
  }

  async requireIdentity(credential: OAuthToken): Promise<GitHubUserIdentity> {
    const identity = await this.callAsUser(
      credential,
      () => this.github.getCurrentUser(credential.accessToken!),
    );
    if (identity.type !== "User") {
      throw new GitHubInteractiveCredentialError(
        "credential_unavailable",
        "The connected GitHub identity is invalid",
      );
    }
    return identity;
  }

  private async requireUsableCredential(userId: string, credentialId?: string): Promise<OAuthToken> {
    const credentials = (await this.tokens.getTokens(userId, "github"))
      .filter(token => token.authType === "app_oauth");
    const selected = credentialId
      ? credentials.find(token => token.id === credentialId)
      : credentials.length === 1 ? credentials[0] : undefined;
    if (!selected || selected.metadata?.reconnectRequired === true) {
      throw new GitHubInteractiveCredentialError(
        "authorization_required",
        "GitHub user authorization is required",
      );
    }
    if (!isExpired(selected)) {
      if (!selected.accessToken) throw authorizationRequired();
      return selected;
    }
    if (!selected.refreshToken) {
      await this.tokens.markReconnectRequired(selected, "no_refresh_token");
      throw authorizationRequired();
    }
    try {
      const refreshed = await this.tokens.refreshCredential(selected, async current => {
        if (!current.refreshToken) throw authorizationRequired();
        const result = await this.github.refresh(current.refreshToken);
        return {
          accessToken: result.accessToken,
          refreshToken: result.refreshToken ?? current.refreshToken,
          expiresAt: result.expiresAt,
          scopes: result.scopes ? [...result.scopes] : current.scopes,
          metadata: {
            ...current.metadata,
            reconnectRequired: false,
            reconnectRequiredReason: null,
          },
        };
      });
      if (!refreshed.accessToken) throw authorizationRequired();
      return refreshed;
    } catch (error) {
      if (error instanceof OAuthRefreshRejectedError) {
        throw new GitHubInteractiveCredentialError(
          "authorization_required",
          "GitHub user authorization must be renewed",
          { cause: error },
        );
      }
      if (error instanceof GitHubInteractiveCredentialError) throw error;
      throw new GitHubInteractiveCredentialError(
        "credential_unavailable",
        "GitHub user authorization is temporarily unavailable",
        { cause: error instanceof Error ? error : undefined },
      );
    }
  }

  private async requireInstallationVisible(credential: OAuthToken, installationId: string): Promise<void> {
    if (!(await this.isInstallationVisible(credential, installationId))) {
      throw new GitHubInteractiveCredentialError(
        "authorization_required",
        "The connected GitHub user can no longer access this installation",
      );
    }
  }

  private async isInstallationVisible(credential: OAuthToken, installationId: string): Promise<boolean> {
    return (await this.findInstallation(credential, installationId)) !== undefined;
  }

  private async findInstallation(
    credential: OAuthToken,
    installationId: string,
  ): Promise<GitHubUserInstallation | undefined> {
    const installations = await this.callAsUser(
      credential,
      () => this.github.listInstallations(credential.accessToken!),
    );
    return installations.find(candidate => candidate.id === installationId);
  }

  private async callAsUser<T>(credential: OAuthToken, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof GitHubUserAuthorizationRejectedError) {
        await this.tokens.markReconnectRequired(credential, "provider_rejected_authorization");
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
      throw error;
    }
  }
}

function isExpired(credential: OAuthToken): boolean {
  return !!credential.expiresAt
    && credential.expiresAt.getTime() <= Date.now() + EXPIRY_SKEW_MS;
}

function stringMetadata(credential: OAuthToken | undefined, key: string): string | undefined {
  const value = credential?.metadata?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function authorizationRequired(): GitHubInteractiveCredentialError {
  return new GitHubInteractiveCredentialError(
    "authorization_required",
    "GitHub user authorization is required",
  );
}
