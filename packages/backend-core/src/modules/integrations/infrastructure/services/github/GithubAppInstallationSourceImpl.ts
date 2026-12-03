import { createAppAuth } from "@octokit/auth-app";
import { inject, injectable } from "inversify";
import { Octokit } from "octokit";
import type { GithubAppInstallationSource } from "../../../application/ports/providers/GithubAppInstallationSource.js";
import type { GithubAppInstallation } from "../../../domain/models/GithubAppInstallation.js";
import type { GitHubAppProfileResolver } from "../../../../../shared/integrations/github/GitHubAppProfile.js";
import { IntegrationTypes } from "../../di/types.js";

const API_VERSION_HEADERS = { "X-GitHub-Api-Version": "2022-11-28" };

@injectable()
export class GithubAppInstallationSourceImpl implements GithubAppInstallationSource {
  constructor(
    @inject(IntegrationTypes.GitHubAppProfileResolver)
    private readonly profiles: GitHubAppProfileResolver,
  ) {}

  async list(appProfile: string): Promise<readonly GithubAppInstallation[]> {
    const octokit = await this.getAppOctokit(appProfile);
    const installations: GithubAppInstallation[] = [];
    for (let page = 1; ; page += 1) {
      const response = await octokit.request("GET /app/installations", {
        page,
        per_page: 100,
        headers: API_VERSION_HEADERS,
      });
      for (const installation of response.data) {
        installations.push(mapInstallation(appProfile, installation));
      }
      if (response.data.length < 100) break;
    }
    return Object.freeze(installations);
  }

  async getById(
    appProfile: string,
    providerInstallationId: string,
  ): Promise<GithubAppInstallation | undefined> {
    const installationId = Number(providerInstallationId);
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new Error("GitHub App installation ID is invalid");
    }
    const octokit = await this.getAppOctokit(appProfile);
    try {
      const response = await octokit.request("GET /app/installations/{installation_id}", {
        installation_id: installationId,
        headers: API_VERSION_HEADERS,
      });
      return mapInstallation(appProfile, response.data);
    } catch (error) {
      if (getHttpStatus(error) === 404) return undefined;
      throw error;
    }
  }

  async getForRepository(
    appProfile: string,
    owner: string,
    repository: string,
  ): Promise<GithubAppInstallation> {
    const octokit = await this.getAppOctokit(appProfile);
    const response = await octokit.request("GET /repos/{owner}/{repo}/installation", {
      owner,
      repo: repository,
      headers: API_VERSION_HEADERS,
    });
    return mapInstallation(appProfile, response.data);
  }

  private async getAppOctokit(appProfile: string): Promise<Octokit> {
    const profile = await this.profiles.resolve(appProfile);
    return new Octokit({
      authStrategy: createAppAuth,
      auth: { appId: profile.appId, privateKey: profile.privateKey },
    });
  }
}

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("status" in error)) return undefined;
  return typeof error.status === "number" ? error.status : undefined;
}

function mapInstallation(
  appProfile: string,
  installation: {
    id: number;
    account: { id: number; login?: string; slug?: string; type?: string } | null;
    repository_selection: "all" | "selected";
    permissions: Record<string, string | undefined>;
    created_at: string;
    updated_at: string;
    suspended_at: string | null;
  },
): GithubAppInstallation {
  if (!installation.account) throw new Error("GitHub App installation account is unavailable");
  const accountLogin = installation.account.login ?? installation.account.slug;
  if (!accountLogin) throw new Error("GitHub App installation account identity is unavailable");
  const permissions = Object.fromEntries(
    Object.entries(installation.permissions).filter((entry): entry is [string, string] => Boolean(entry[1])),
  );
  return Object.freeze({
    appProfile,
    providerInstallationId: String(installation.id),
    providerAccountId: String(installation.account.id),
    providerAccountLogin: accountLogin,
    providerAccountType: installation.account.type ?? "Unknown",
    repositorySelection: installation.repository_selection,
    permissions: Object.freeze(permissions),
    status: installation.suspended_at ? "suspended" : "active",
    statusChangedAt: new Date(installation.suspended_at ?? installation.updated_at),
    installedAt: new Date(installation.created_at),
    suspendedAt: installation.suspended_at ? new Date(installation.suspended_at) : null,
    deletedAt: null,
    lastVerifiedAt: new Date(),
  });
}
