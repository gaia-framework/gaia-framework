export interface VerifiedGitHubActionsIdentity {
  readonly jti: string;
  readonly subject: string;
  readonly repositoryId: string;
  readonly repositoryOwnerId: string;
  readonly repository: string;
  readonly repositoryOwner: string;
  readonly eventName: string;
  readonly workflowRunId: string;
  readonly workflowRunAttempt: number;
  readonly jobWorkflowRef: string;
  readonly jobWorkflowSha: string;
  readonly expiresAt: Date;
}

export interface GitHubActionsOidcVerifier {
  verify(token: string): Promise<VerifiedGitHubActionsIdentity>;
}

