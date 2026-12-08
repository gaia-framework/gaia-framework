import type { GitHubAppUserAuthorizationService } from '../../../integrations/application/services/providers/GitHubAppUserAuthorizationService.js';
import { GitHubInteractiveCredentialError } from '../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import { WorkflowError } from '../../domain/Workflow.js';
import type { WorkflowSource } from '../../domain/WorkflowBinding.js';

export type GitHubWorkflowSource = Extract<WorkflowSource, { kind: 'github_webhook' }>;
export type GitHubSourceAccess = (owner: string, source: GitHubWorkflowSource) => Promise<void>;
export function githubSourceAccess(
  auth: Pick<GitHubAppUserAuthorizationService, 'requireLinkedInstallation' | 'requireRepository'>,
): GitHubSourceAccess {
  return async (userId, source) => {
    const [owner, name] = source.repository.split('/');
    try {
      const credential = await auth.requireLinkedInstallation(userId, source.installationId);
      const repo = await auth.requireRepository(credential, source.installationId, owner, name, false);
      if (repo.id !== source.repositoryId)
        throw new WorkflowError(403, 'workflow_repo_denied', 'GitHub repository identity changed');
    } catch (error) {
      if (error instanceof WorkflowError) throw error;
      if (error instanceof GitHubInteractiveCredentialError && error.code !== 'credential_unavailable') {
        throw new WorkflowError(403, 'workflow_repo_denied', 'GitHub repository access is required');
      }
      throw new WorkflowError(503, 'workflow_github_unavailable', 'GitHub authorization is unavailable');
    }
  };
}
