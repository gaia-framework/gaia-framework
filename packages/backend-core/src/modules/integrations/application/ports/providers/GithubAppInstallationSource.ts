import type { GithubAppInstallation } from "../../../domain/models/GithubAppInstallation.js";

export interface GithubAppInstallationSource {
  list(appProfile: string): Promise<readonly GithubAppInstallation[]>;
  getById(
    appProfile: string,
    providerInstallationId: string,
  ): Promise<GithubAppInstallation | undefined>;
  getForRepository(
    appProfile: string,
    owner: string,
    repository: string,
  ): Promise<GithubAppInstallation>;
}
