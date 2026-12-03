export type WorkspaceGitCredentialPurpose = "clone" | "push";

export interface IssueWorkspaceGitCredentialInput {
  runToken: string;
  runId: string;
  purpose: WorkspaceGitCredentialPurpose;
  repoUrl: string;
}

export interface WorkspaceGitCredential {
  token: string;
  expiresAt?: Date;
}

export interface IsolatedCloneIntent {
  repoUrl: string;
  branch?: string;
  directory?: string;
}

export interface IsolatedCloneApproval {
  runId: string;
  parentRunId: string;
  generation: number;
  commandId: string;
  requestHash: string;
  repoUrl: string;
  expiresAt: string;
  token?: string;
}

export interface WorkspaceGitCredentialAppService {
  authorizeIsolatedRemote?(runToken: string, input: unknown): Promise<IsolatedRemoteApproval>;
  authorizeIsolatedClone?(runToken: string, input: unknown): Promise<IsolatedCloneApproval>;
  issueCredential(input: IssueWorkspaceGitCredentialInput): Promise<WorkspaceGitCredential>;
}

export interface IsolatedRemoteApproval extends IsolatedCloneApproval {
  action: 'git_fetch' | 'git_push';
  phase: 'read' | 'write' | 'deliver';
}

export class WorkspaceGitCredentialError extends Error {
  constructor(
    public readonly statusCode: 400 | 401 | 403 | 500,
    public readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WorkspaceGitCredentialError";
  }
}
