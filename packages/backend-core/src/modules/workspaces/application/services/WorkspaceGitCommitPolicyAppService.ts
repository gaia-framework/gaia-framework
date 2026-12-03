export interface ResolveWorkspaceGitCommitPolicyInput {
  readonly runToken: string;
  readonly runId: string;
  readonly repoUrl: string;
}

export interface WorkspaceGitCommitPolicy {
  readonly author: { readonly name: string; readonly email: string };
  readonly committer: { readonly name: string; readonly email: string };
  readonly coAuthor: { readonly name: string; readonly email: string };
  readonly provenance: {
    readonly runId: string;
    readonly runUrl?: string;
  };
}

export interface WorkspaceGitCommitPolicyAppService {
  resolvePolicy(input: ResolveWorkspaceGitCommitPolicyInput): Promise<WorkspaceGitCommitPolicy>;
}

export class WorkspaceGitCommitPolicyError extends Error {
  constructor(
    public readonly statusCode: 400 | 401 | 403 | 500,
    public readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WorkspaceGitCommitPolicyError";
  }
}
