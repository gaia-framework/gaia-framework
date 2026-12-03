export interface GitHubCommitIdentityRequest {
  readonly userId: string;
  readonly repository: {
    readonly owner: string;
    readonly name: string;
  };
}

export interface GitHubCommitIdentity {
  readonly app: {
    readonly name: string;
    readonly email: string;
  };
  readonly human: {
    readonly name: string;
    readonly email: string;
  };
}

export interface GitHubCommitIdentityProvider {
  resolve(request: GitHubCommitIdentityRequest): Promise<GitHubCommitIdentity>;
}
