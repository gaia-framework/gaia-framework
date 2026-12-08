import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { OAuthRefreshRejectedError } from "../../../../../shared/interfaces/OauthTokenStore.js";
import type {
  GitHubUserAccessGateway,
  GitHubUserIdentity,
  GitHubUserInstallation,
  GitHubUserRepository,
} from "../../../application/ports/providers/GitHubUserAccessGateway.js";
import {
  GitHubUserAccessDeniedError,
  GitHubUserAuthorizationRejectedError,
} from "../../../application/ports/providers/GitHubUserAccessGateway.js";

const API_ROOT = "https://api.github.com";
const MAXIMUM_PAGES = 10;

@injectable()
export class GitHubUserAccessGatewayImpl implements GitHubUserAccessGateway {
  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly config: ConfigService,
  ) {}

  async refresh(refreshToken: string) {
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: this.config.getString("integrations.github.app.clientId"),
        client_secret: this.config.getString("integrations.github.app.clientSecret"),
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    });
    if (response.status === 400 || response.status === 401) {
      throw new OAuthRefreshRejectedError("provider_rejected_refresh");
    }
    if (!response.ok) throw new Error("GitHub user authorization refresh is unavailable");
    const value = await response.json() as Record<string, unknown>;
    if (typeof value.access_token !== "string" || value.access_token.length === 0) {
      throw new Error("GitHub user authorization refresh returned an invalid response");
    }
    return {
      accessToken: value.access_token,
      refreshToken: typeof value.refresh_token === "string" ? value.refresh_token : undefined,
      expiresAt: typeof value.expires_in === "number"
        ? new Date(Date.now() + value.expires_in * 1000)
        : undefined,
      scopes: typeof value.scope === "string"
        ? value.scope.split(/[ ,]+/).filter(Boolean)
        : undefined,
    };
  }

  async listInstallations(accessToken: string): Promise<readonly GitHubUserInstallation[]> {
    const values = await this.fetchPages(accessToken, "/user/installations", "installations");
    // Visibility alone is insufficient: GitHub may still list suspended installations.
    // Only an explicit provider null authorizes use; absent/malformed states fail closed.
    return values.filter(value => value.suspended_at === null).map(value => ({
      id: requiredIdentifier(value.id),
      accountLogin: requiredString(record(value.account).login),
      accountType: requiredString(record(value.account).type),
      accountId: requiredIdentifier(record(value.account).id),
      permissions: stringRecord(value.permissions),
    }));
  }

  async listInstallationRepositories(
    accessToken: string,
    installationId: string,
  ): Promise<readonly GitHubUserRepository[]> {
    await this.requireActiveInstallation(accessToken, installationId);
    const values = await this.fetchPages(
      accessToken,
      `/user/installations/${encodeURIComponent(installationId)}/repositories`,
      "repositories",
    );
    // Repository permissions can remain visible after suspension. Recheck the
    // same installation after that request before returning credential authority.
    await this.requireActiveInstallation(accessToken, installationId);
    return values.map(mapRepository);
  }

  private async requireActiveInstallation(accessToken: string, installationId: string): Promise<void> {
    const installations = await this.listInstallations(accessToken);
    if (!installations.some(installation => installation.id === installationId)) {
      throw new GitHubUserAccessDeniedError();
    }
  }

  async getRepository(
    accessToken: string,
    owner: string,
    repository: string,
  ): Promise<GitHubUserRepository | undefined> {
    const response = await this.request(
      accessToken,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`,
    );
    if (response.status === 401) throw new GitHubUserAuthorizationRejectedError();
    if (response.status === 404 || response.status === 403) return undefined;
    if (!response.ok) throw new Error("GitHub repository authorization is unavailable");
    return mapRepository(await readProviderRecord(response));
  }

  async getCurrentUser(accessToken: string): Promise<GitHubUserIdentity> {
    const response = await this.request(accessToken, "/user");
    if (response.status === 401) throw new GitHubUserAuthorizationRejectedError();
    if (response.status === 403) throw new GitHubUserAccessDeniedError();
    if (!response.ok) throw new Error("GitHub user identity is unavailable");
    return mapIdentity(await readProviderRecord(response));
  }

  async getUser(accessToken: string, login: string): Promise<GitHubUserIdentity | undefined> {
    const response = await this.request(accessToken, `/users/${encodeURIComponent(login)}`);
    if (response.status === 401) throw new GitHubUserAuthorizationRejectedError();
    if (response.status === 404) return undefined;
    if (response.status === 403) throw new GitHubUserAccessDeniedError();
    if (!response.ok) throw new Error("GitHub account identity is unavailable");
    return mapIdentity(await readProviderRecord(response));
  }

  private async fetchPages(
    accessToken: string,
    path: string,
    property: string,
  ): Promise<readonly Record<string, unknown>[]> {
    const result: Record<string, unknown>[] = [];
    for (let page = 1; page <= MAXIMUM_PAGES; page += 1) {
      const separator = path.includes("?") ? "&" : "?";
      const response = await this.request(accessToken, `${path}${separator}per_page=100&page=${page}`);
      if (response.status === 401) {
        throw new GitHubUserAuthorizationRejectedError();
      }
      if (response.status === 403) throw new GitHubUserAccessDeniedError();
      if (!response.ok) throw new Error("GitHub user authorization is unavailable");
      const body = await readProviderRecord(response);
      const pageValues = Array.isArray(body[property])
        ? body[property] as Record<string, unknown>[]
        : [];
      result.push(...pageValues);
      if (pageValues.length < 100) return result;
    }
    throw new Error("GitHub user authorization result exceeds the supported page limit");
  }

  private request(accessToken: string, path: string): Promise<Response> {
    return fetch(`${API_ROOT}${path}`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${accessToken}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
  }
}

function mapRepository(value: Record<string, unknown>): GitHubUserRepository {
  const owner = record(value.owner);
  const permissions = record(value.permissions);
  const isPrivate = value.private === true;
  return {
    id: value.id == null ? undefined : requiredIdentifier(value.id),
    owner: requiredString(owner.login),
    name: requiredString(value.name),
    fullName: requiredString(value.full_name),
    private: isPrivate,
    htmlUrl: requiredString(value.html_url),
    description: typeof value.description === "string" ? value.description : null,
    canRead: !isPrivate || permissions.pull === true || permissions.push === true || permissions.admin === true,
    canWrite: permissions.push === true || permissions.maintain === true || permissions.admin === true,
  };
}

function mapIdentity(value: Record<string, unknown>): GitHubUserIdentity {
  const type = requiredString(value.type);
  if (type !== "User" && type !== "Bot") {
    throw new Error("GitHub returned an invalid account identity");
  }
  const id = requiredIdentifier(value.id);
  const login = requiredString(value.login);
  const validLogin = type === "User"
    ? /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)
    : /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,99})\[bot\]$/.test(login);
  if (!/^\d{1,20}$/.test(id) || !validLogin) {
    throw new Error("GitHub returned an invalid account identity");
  }
  return {
    id,
    login,
    type,
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("GitHub returned an invalid authorization response");
  }
  return value;
}

async function readProviderRecord(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  return record(JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
    if (key === "id" && typeof value === "number" && context?.source) {
      if (!/^\d+$/.test(context.source)) throw new Error("GitHub returned an invalid numeric identifier");
      return context.source;
    }
    return value;
  }));
}

function requiredIdentifier(value: unknown): string {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  throw new Error("GitHub returned an invalid authorization response");
}

function stringRecord(value: unknown): Readonly<Record<string, string>> {
  const entries = Object.entries(record(value))
    .filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return Object.freeze(Object.fromEntries(entries));
}
