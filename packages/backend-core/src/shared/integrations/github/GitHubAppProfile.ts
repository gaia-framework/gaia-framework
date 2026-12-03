export interface GitHubAppProfile {
  readonly name: string;
  readonly appId: string;
  readonly appSlug?: string;
  readonly webhookSecret?: string;
  readonly privateKey: string;
}

export interface GitHubAppProfileResolver {
  resolve(profileName: string): Promise<GitHubAppProfile>;
}

