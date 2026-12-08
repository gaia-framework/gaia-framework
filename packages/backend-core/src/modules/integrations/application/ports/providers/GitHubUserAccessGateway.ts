export interface GitHubUserInstallation {
  readonly id: string;
  readonly accountLogin: string;
  readonly accountType: string;
  readonly accountId: string;
  readonly permissions: Readonly<Record<string, string>>;
}

export interface GitHubUserRepository {
  readonly id?: string;
  readonly owner: string;
  readonly name: string;
  readonly fullName: string;
  readonly private: boolean;
  readonly htmlUrl: string;
  readonly description?: string | null;
  readonly canRead: boolean;
  readonly canWrite: boolean;
}

export interface GitHubUserIdentity {
  readonly id: string;
  readonly login: string;
  readonly type: "User" | "Bot";
}

export interface GitHubUserAccessGateway {
  refresh(refreshToken: string): Promise<{
    readonly accessToken: string;
    readonly refreshToken?: string;
    readonly expiresAt?: Date;
    readonly scopes?: readonly string[];
  }>;
  listInstallations(accessToken: string): Promise<readonly GitHubUserInstallation[]>;
  listInstallationRepositories(
    accessToken: string,
    installationId: string,
  ): Promise<readonly GitHubUserRepository[]>;
  getRepository(
    accessToken: string,
    owner: string,
    repository: string,
  ): Promise<GitHubUserRepository | undefined>;
  getCurrentUser(accessToken: string): Promise<GitHubUserIdentity>;
  getUser(accessToken: string, login: string): Promise<GitHubUserIdentity | undefined>;
}

export class GitHubUserAuthorizationRejectedError extends Error {
  constructor() {
    super("GitHub rejected the user authorization");
    this.name = "GitHubUserAuthorizationRejectedError";
  }
}

export class GitHubUserAccessDeniedError extends Error {
  constructor() {
    super("GitHub denied access for the current user authorization");
    this.name = "GitHubUserAccessDeniedError";
  }
}
