import { createAppAuth } from "@octokit/auth-app";
import { inject, injectable } from "inversify";
import type { GitHubAppProfileResolver } from "../../../../../shared/integrations/github/GitHubAppProfile.js";
import type {
  GitHubInstallationToken,
  GitHubInstallationTokenProvider,
  GitHubInstallationTokenRequest,
} from "../../../../../shared/integrations/github/GitHubInstallationTokenProvider.js";
import { IntegrationTypes } from "../../di/types.js";

@injectable()
export class GitHubInstallationTokenProviderImpl implements GitHubInstallationTokenProvider {
  constructor(
    @inject(IntegrationTypes.GitHubAppProfileResolver)
    private readonly profiles: GitHubAppProfileResolver,
  ) {}

  async createToken(request: GitHubInstallationTokenRequest): Promise<GitHubInstallationToken> {
    const profile = await this.profiles.resolve(request.appProfile);
    const installationId = parseNumericId(request.installationId, "installation");
    const auth = createAppAuth({
      appId: profile.appId,
      privateKey: profile.privateKey,
      installationId,
    });
    const result = await auth({
      type: "installation",
      installationId,
      repositoryIds: request.repositoryIds?.map(id => parseNumericId(id, "repository")),
      permissions: request.permissions,
    });
    return Object.freeze({ token: result.token, expiresAt: new Date(result.expiresAt) });
  }
}

function parseNumericId(value: string, label: string): number {
  if (!/^\d+$/.test(value)) throw new Error(`Invalid GitHub ${label} ID`);
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Invalid GitHub ${label} ID`);
  return id;
}

