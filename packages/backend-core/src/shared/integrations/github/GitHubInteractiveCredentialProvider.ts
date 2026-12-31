export type GitHubInteractiveCredentialOperation = "list" | "read" | "write";

export interface GitHubInteractiveCredentialRequest {
  readonly userId: string;
  readonly repository?: {
    readonly owner: string;
    readonly name: string;
  };
  readonly installation?: { readonly id: string; readonly repositoryId?: string };
  readonly operation: GitHubInteractiveCredentialOperation;
  readonly includeIdentity?: boolean;
}

export interface GitHubInteractiveCredential {
  readonly token: string;
  readonly expiresAt?: Date;
  readonly grantIdentity?: string;
  readonly installationId?: string;
  readonly strategy: "github_app_user" | "oauth";
  readonly identity?: {
    readonly id: string;
    readonly login: string;
  };
}

export type GitHubInteractiveCredentialFailureCode =
  | "authorization_required"
  | "installation_unavailable"
  | "repository_denied"
  | "credential_unavailable";

export class GitHubInteractiveCredentialError extends Error {
  constructor(
    public readonly code: GitHubInteractiveCredentialFailureCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "GitHubInteractiveCredentialError";
  }
}

export interface GitHubInteractiveCredentialProvider {
  resolve(request: GitHubInteractiveCredentialRequest): Promise<GitHubInteractiveCredential>;
}
