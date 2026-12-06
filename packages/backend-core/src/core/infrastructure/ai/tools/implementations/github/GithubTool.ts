import { inject, injectable } from "inversify";
import { GithubService } from "./GithubService.js";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { githubToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";

@injectable()
export class GithubTool extends BaseTool {
  id: string = "github";
  description: string = "Github tool";

  constructor(
    @inject(CoreTypes.GithubService) private readonly githubService: GithubService
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: githubToolSchemas.generate_github_authorization_url,
        handler: (_args: any, userId: string) => this.githubService.generateAuthorizationUrl(userId),
      },
      {
        schema: githubToolSchemas.generate_github_app_installation_url,
        handler: (_args: any, userId: string) => this.githubService.generateAppInstallationUrl(userId),
      },
      {
        schema: githubToolSchemas.remove_github_integration,
        handler: (args: any, userId: string) => this.githubService.removeGithubIntegration(userId, args.accountUsername),
      },
      {
        schema: githubToolSchemas.list_github_integrations,
        handler: (_args: any, userId: string) => this.githubService.listGithubIntegrations(userId),
      },
      {
        schema: githubToolSchemas.get_repository_info,
        handler: (args: any, userId: string) => this.githubService.getRepositoryInfo(args, userId),
      },
      {
        schema: githubToolSchemas.get_user_repo_list,
        handler: (_args: any, userId: string) => this.githubService.getRepositoryList(userId),
      },
      {
        schema: githubToolSchemas.get_app_installation_repo_list,
        handler: (_args: any, userId: string) => this.githubService.getAppInstallationRepositoryList(userId),
      },
      {
        schema: githubToolSchemas.get_public_repo_list,
        handler: (args: any, userId: string) => this.githubService.getPublicRepositoryList(args.username, userId),
      },
      {
        schema: githubToolSchemas.get_repo_contents,
        handler: (args: any, userId: string) => this.githubService.getRepositoryContents(args, userId),
      },
      {
        schema: githubToolSchemas.upload_file_to_repo,
        argumentDisplay: {
          fields: {
            content: { collapsed: true, label: "File content" },
          },
        },
        handler: (
          args: any,
          userId: string,
          _conversationId?: string,
          context?: ToolExecutionContext,
        ) => this.githubService.uploadFile(args, userId, context),
      },
      {
        schema: githubToolSchemas.open_pull_request,
        handler: (args: any, userId: string) => this.githubService.openPullRequest(args, userId),
      },
      {
        schema: githubToolSchemas.create_branch,
        handler: (args: any, userId: string) => this.githubService.createBranch(args, userId),
      },
      {
        schema: githubToolSchemas.get_pull_request,
        handler: (args: any, userId: string) => this.githubService.getPullRequest(args, userId),
      },
      {
        schema: githubToolSchemas.get_repo_issues,
        handler: (args: any, userId: string) => this.githubService.getIssues(args, userId),
      },
      {
        schema: githubToolSchemas.get_repo_pull_requests,
        handler: (args, userId, _conversationId, context) =>
          this.githubService.getPullRequests(args, userId, context?.abortSignal),
      },
      {
        schema: githubToolSchemas.check_branch_exists,
        handler: (args: any, userId: string) => this.githubService.checkBranchExists(args, userId),
      },
      {
        schema: githubToolSchemas.create_user_repo,
        handler: (args: any, userId: string) => this.githubService.createUserRepository(args, userId),
      },
      {
        schema: githubToolSchemas.create_org_repo,
        handler: (args: any, userId: string) => this.githubService.createOrgRepository(args, userId),
      },
      {
        schema: githubToolSchemas.create_pull_request_review_comment,
        argumentDisplay: {
          fields: {
            body: { collapsed: true, label: "Review comment" },
          },
        },
        handler: (args: any, userId: string) => this.githubService.createPrReviewComment(args, userId),
      },
      {
        schema: githubToolSchemas.get_pull_request_files,
        handler: (args: any, userId: string) => this.githubService.getPullRequestFiles(args, userId),
      },
      {
        schema: githubToolSchemas.get_pull_request_file_content,
        handler: (args: any, userId: string) => this.githubService.getDataFromContentUrl(args, userId),
      },
    ];
  }
}
