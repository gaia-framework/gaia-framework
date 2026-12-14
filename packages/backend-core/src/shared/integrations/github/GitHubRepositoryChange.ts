/** A signed delivery can request a fresh read. It carries neither owner identity nor access. */
export interface GitHubRepositoryChange {
  installationId: string;
  repositoryId: string;
  repository: string;
}

export interface GitHubRepositoryChangeListener {
  changed(change: GitHubRepositoryChange): Promise<void>;
}

export const gitHubRepositoryChange = Symbol.for('gaia.gitHubRepositoryChange');

export type GitHubInstallationOwners = (
  installationId: string,
) => Promise<{ userId: string; identityId: string; createdAt: Date }[]>;

export const gitHubInstallationOwners = Symbol.for('gaia.gitHubInstallationOwners');
