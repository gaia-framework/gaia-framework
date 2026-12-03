export interface GitHubInstallationTokenRequest {
  readonly appProfile: string;
  readonly installationId: string;
  readonly repositoryIds?: readonly string[];
  readonly permissions?: Readonly<Record<string, "read" | "write">>;
}

export interface GitHubInstallationToken {
  readonly token: string;
  readonly expiresAt: Date;
}

export interface GitHubInstallationTokenProvider {
  createToken(request: GitHubInstallationTokenRequest): Promise<GitHubInstallationToken>;
}

