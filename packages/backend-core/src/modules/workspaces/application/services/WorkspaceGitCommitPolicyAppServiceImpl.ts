import { trimTrailingSlashes } from "../../../../shared/utils/trimSlashes.js";
import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { WorkspaceRunAppService } from "../../../../shared/application/services/workspaces/WorkspaceRunAppService.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { GitHubCommitIdentityProvider } from "../../../../shared/integrations/github/GitHubCommitIdentityProvider.js";
import { GitHubInteractiveCredentialError } from "../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import {
  InvalidGitHubRepositoryUrlError,
  normalizeGitHubRepositoryUrl,
} from "../../domain/models/GitHubRepositoryUrl.js";
import type {
  ResolveWorkspaceGitCommitPolicyInput,
  WorkspaceGitCommitPolicy,
  WorkspaceGitCommitPolicyAppService,
} from "./WorkspaceGitCommitPolicyAppService.js";
import { WorkspaceGitCommitPolicyError } from "./WorkspaceGitCommitPolicyAppService.js";

@injectable()
export class WorkspaceGitCommitPolicyAppServiceImpl implements WorkspaceGitCommitPolicyAppService {
  constructor(
    @inject(SharedTypes.WorkspaceRunAppService)
    private readonly workspaceRuns: WorkspaceRunAppService,
    @inject(SharedTypes.GitHubCommitIdentityProvider)
    private readonly identities: GitHubCommitIdentityProvider,
    @inject(CoreTypes.ConfigService)
    private readonly config: ConfigService,
  ) {}

  async resolvePolicy(input: ResolveWorkspaceGitCommitPolicyInput): Promise<WorkspaceGitCommitPolicy> {
    const run = await this.verifyRun(input.runToken);
    if (run.id !== input.runId) {
      throw new WorkspaceGitCommitPolicyError(
        403,
        "workspace_run_mismatch",
        "Run ID does not match the authenticated Workspace Run",
      );
    }
    const parentRunId = run.parentRunId;
    if (!parentRunId) {
      throw new WorkspaceGitCommitPolicyError(
        403,
        "workspace_parent_run_required",
        "Workspace Git commits require an owning AI Run",
      );
    }
    const repository = this.validateRepository(input.repoUrl);
    const perform = async () => {
      try {
        const identity = await this.identities.resolve({ userId: run.userId, repository });
        const runUrl = run.conversationId
          ? `${trimTrailingSlashes(this.config.getString("frontendBaseUrl"))}/conversations/${encodeURIComponent(run.conversationId)}`
          : undefined;
        return Object.freeze({
          author: identity.app,
          committer: identity.app,
          coAuthor: identity.human,
          provenance: Object.freeze({ runId: parentRunId, ...(runUrl ? { runUrl } : {}) }),
        });
      } catch (error) {
        if (error instanceof GitHubInteractiveCredentialError && error.code !== "credential_unavailable") {
          throw new WorkspaceGitCommitPolicyError(
            403,
            `github_${error.code}`,
            error.message,
            { cause: error },
          );
        }
        throw new WorkspaceGitCommitPolicyError(
          500,
          "github_commit_identity_unavailable",
          "GitHub commit identity is unavailable",
          { cause: error instanceof Error ? error : undefined },
        );
      }
    };
    if (!run.gui || !run.durable || !run.computerId) return perform();
    if (!this.workspaceRuns.withPrivateGuiActivity) throw new Error('Workspace activity authority is unavailable');

    return this.workspaceRuns.withPrivateGuiActivity(run, 'github_commit_policy', perform);
  }

  private async verifyRun(runToken: string) {
    try {
      return await this.workspaceRuns.verifyRunTokenAndGetRun(runToken);
    } catch (error) {
      throw new WorkspaceGitCommitPolicyError(
        401,
        "workspace_run_unauthorized",
        "Workspace Run authentication failed",
        { cause: error instanceof Error ? error : undefined },
      );
    }
  }

  private validateRepository(repoUrl: string): { owner: string; name: string } {
    try {
      const normalized = new URL(normalizeGitHubRepositoryUrl(repoUrl));
      const [owner, repository] = normalized.pathname.slice(1).split("/");
      return { owner, name: repository.replace(/\.git$/, "") };
    } catch (error) {
      if (error instanceof InvalidGitHubRepositoryUrlError) {
        throw new WorkspaceGitCommitPolicyError(
          400,
          "invalid_github_repository",
          error.message,
          { cause: error },
        );
      }
      throw error;
    }
  }
}
