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
type InstallationLookup = (credential: OAuthToken) => Promise<readonly GitHubUserInstallation[]>;
type InstallationAuthority = { credential: OAuthToken; installation: GitHubUserInstallation };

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
    return (await this.linkedAuthority(userId, link, this.installationLookup())).credential;
  }

  async requireLinkedInstallation(userId: string, installationId: string): Promise<OAuthToken> {
    const tokens = await this.tokens.getTokens(userId, "github", installationId);
    const link = tokens.find(token => token.authType === "app_installation" && token.providerAccountId === installationId);
    if (!link) throw new GitHubInteractiveCredentialError("installation_unavailable", "Link the selected GitHub installation");
    return this.requireLinkedAuthorization(userId, link);
  }

  async listLinkedInstallations(userId: string): Promise<GitHubUserInstallation[]> {
    const links = (await this.tokens.getTokens(userId, "github")).filter(token => token.authType === "app_installation");
    const lookup = this.installationLookup();
    const installations: GitHubUserInstallation[] = [];
    for (const link of links) {
      try {
        installations.push((await this.linkedAuthority(userId, link, lookup)).installation);
      } catch (error) {
        // A stale or ambiguous link is unavailable. A provider outage must stay distinguishable from an empty catalog.
        if (!isUnavailableGrant(error)) throw error;
      }
    }
    return installations;
  }

  /** Settings can offer an unlinked installation when exactly one current GitHub identity can link it. */
  async listLinkableInstallations(userId: string, tokens: OAuthToken[]): Promise<GitHubUserInstallation[]> {
    const lookup = this.installationLookup();
    const visible = new Map<string, Map<string, GitHubUserInstallation>>();
    for (const token of tokens.filter(item => item.authType === "app_oauth")) {
      try {
        const credential = await this.requireUsableCredential(userId, token.id);
        for (const installation of await lookup(credential)) {
          const candidates = visible.get(installation.id) ?? new Map<string, GitHubUserInstallation>();
          candidates.set(credential.id, installation);
          visible.set(installation.id, candidates);
        }
      } catch (error) {
        if (!isUnavailableGrant(error)) throw error;
      }
    }
    const links = new Map(tokens.filter(item => item.authType === "app_installation")
      .map(link => [link.providerAccountId, stringMetadata(link, "authorizingCredentialId")]));
    const choices: GitHubUserInstallation[] = [];
    for (const [id, candidates] of visible) {
      const boundId = links.get(id);
      const candidate = boundId ? candidates.get(boundId) : candidates.size === 1 ? [...candidates.values()][0] : undefined;
      if (candidate) choices.push(candidate);
    }
    return choices;
  }

  private async linkedAuthority(userId: string, link: OAuthToken, lookup: InstallationLookup): Promise<InstallationAuthority> {
    if (link.provider !== "github" || link.authType !== "app_installation" || link.userId !== userId) {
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
      const installation = (await lookup(credential)).find(item => item.id === link.providerAccountId);
      if (!installation) throw authorizationRequired();
      return { credential, installation };
    }

    const { credential, installation: visible } = await this.uniqueVisibleAuthority(userId, link.providerAccountId, lookup);
    await this.bindLegacyLink(userId, link, credential);
    return { credential, installation: visible };
  }

  private async uniqueVisibleAuthority(userId: string, installationId: string, lookup: InstallationLookup): Promise<InstallationAuthority> {
    const candidates = (await this.tokens.getTokens(userId, "github"))
      .filter(token => token.authType === "app_oauth");
    const matches: InstallationAuthority[] = [];
    for (const candidate of candidates) {
      try {
        const credential = await this.requireUsableCredential(userId, candidate.id);
        const installation = (await lookup(credential)).find(item => item.id === installationId);
        if (installation) matches.push({ credential, installation });
      } catch (error) {
        if (!isUnavailableGrant(error)) throw error;
      }
    }
    if (matches.length !== 1) {
      throw new GitHubInteractiveCredentialError(
        "authorization_required",
        "Reconnect GitHub to authorize this installation for your account",
      );
    }
    return matches[0]!;
  }

  private async bindLegacyLink(userId: string, link: OAuthToken, credential: OAuthToken): Promise<void> {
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
  }

  async requireInstallation(
    userId: string,
    installationId: string,
    credentialId?: string,
  ): Promise<{ readonly credential: OAuthToken; readonly installation: GitHubUserInstallation }> {
    if (!credentialId) {
      const tokens = await this.tokens.getTokens(userId, "github");
      if (tokens.filter(item => item.authType === "app_oauth").length > 1) {
        const link = tokens.find(item => item.authType === "app_installation" && item.providerAccountId === installationId);
        const lookup = this.installationLookup();
        return link ? this.linkedAuthority(userId, link, lookup) : this.uniqueVisibleAuthority(userId, installationId, lookup);
      }
    }
    const credential = await this.requireUsableCredential(userId, credentialId);
    const installation = (await this.installationLookup()(credential)).find(item => item.id === installationId);
    if (!installation) {
      throw new GitHubInteractiveCredentialError(
        "repository_denied",
        "The GitHub App installation is not available to the connected GitHub user",
      );
    }
    return { credential, installation };
  }

  private repositoriesForUser(credential: OAuthToken, installationId: string) {
    return this.callAsUser(
      credential,
      () => this.github.listInstallationRepositories(credential.accessToken!, installationId),
    );
  }

  async listReadableRepositories(userId: string, installationId: string) {
    const credential = await this.requireLinkedInstallation(userId, installationId);
    const repositories = await this.repositoriesForUser(credential, installationId);
    return repositories.flatMap(repository => repository.canRead && repository.id
      ? [{ id: repository.id, fullName: repository.fullName }]
      : []);
  }

  async requireRepository(
    credential: OAuthToken,
    installationId: string,
    owner: string,
    repository: string,
    write: boolean,
  ): Promise<GitHubUserRepository> {
    const repositories = await this.repositoriesForUser(credential, installationId);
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

  private installationLookup(): InstallationLookup {
    // Share pagination only within this request. A later admission or dispatch rechecks GitHub.
    const seen = new Map<string, Promise<readonly GitHubUserInstallation[]>>();
    return credential => {
      const key = JSON.stringify([credential.id, credential.credentialVersion ?? 0]);
      const existing = seen.get(key);
      if (existing) return existing;
      const listing = this.callAsUser(credential, () => this.github.listInstallations(credential.accessToken!));
      seen.set(key, listing);
      return listing;
    };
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

function isUnavailableGrant(error: unknown): boolean {
  return error instanceof GitHubInteractiveCredentialError && error.code !== "credential_unavailable";
}
