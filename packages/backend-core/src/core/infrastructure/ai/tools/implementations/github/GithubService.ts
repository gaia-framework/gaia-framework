import { githubDatabaseId, githubPullRequestRef } from "../../../../../../shared/integrations/github/GitHubPullRequestRef.js";
import { GithubPinnedReview } from "./GithubPinnedReview.js";
import { ToolExecutionFailure } from "../../executors/ToolExecutionFailure.js";
import { trimTrailingSlashes } from "../../../../../../shared/utils/trimSlashes.js";
import { inject, injectable, optional } from "inversify";
import { Octokit } from "@octokit/core";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { SharedTypes } from "../../../../../../shared/di/types.js";
import {
  OAuthRefreshRejectedError,
  OAuthTempStateStore,
  OAuthTokenStore,
} from "../../../../../../shared/interfaces/OauthTokenStore.js";
import { randomBytes } from "node:crypto";
import { createAppAuth } from "@octokit/auth-app";
import {
  GitHubInteractiveCredentialError,
  type GitHubInteractiveCredentialOperation,
  type GitHubInteractiveCredentialProvider,
} from "../../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import type { GitHubAppProfileResolver } from '../../../../../../shared/integrations/github/GitHubAppProfile.js';
import type { GitHubCommitIdentityProvider } from "../../../../../../shared/integrations/github/GitHubCommitIdentityProvider.js";
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";

import { requireGitHubIntegrationMethod } from '../../../../../../shared/integrations/github/GitHubIntegrationConfiguration.js';

const MAX_COMMIT_MESSAGE_LENGTH = 4096;
const RESERVED_COMMIT_TRAILER = /^(?:co-authored-by|gaia-run-id|gaia-run-url)\s*:/i;

@injectable()
export class GithubService {
  readonly pinnedReviews: GithubPinnedReview;
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(SharedTypes.OAuthTempStateStore) private readonly tempStateStore: OAuthTempStateStore,
    @inject(SharedTypes.OAuthTokenStore) private readonly tokenStore: OAuthTokenStore,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(SharedTypes.GitHubInteractiveCredentialProvider)
    private readonly interactiveCredentials: GitHubInteractiveCredentialProvider,
    @inject(SharedTypes.GitHubCommitIdentityProvider)
    private readonly commitIdentities: GitHubCommitIdentityProvider,
    @inject(SharedTypes.GitHubAppProfileResolver) @optional()
    private readonly appProfiles?: GitHubAppProfileResolver,
  ) {
    this.pinnedReviews = new GithubPinnedReview(this.interactiveCredentials);
  }

  async generateAuthorizationUrl(userId: string, postConnectRedirectUri?: string, txnId?: string): Promise<{ url: string }> {
    requireGitHubIntegrationMethod(this.configService, 'oauth');
    const clientId = this.configService.getString('integrations.github.oauth.clientId');
    const redirectUri = this.configService.getString('integrations.github.oauth.redirectUri');
    const scopes = this.configService.getStringArray('integrations.github.oauth.scopes').join(" ");

    // Generate a random state and store it in your temp state store, tied to userId
    const state = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, state, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      redirectUri: postConnectRedirectUri,
      txnId,
      type: "oauth"
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: scopes,
      state,
      allow_signup: "true"
    });

    return { url: `https://github.com/login/oauth/authorize?${params.toString()}` };
  }

  async generateAppOAuthAuthorizationUrl(
    userId: string,
    postConnectRedirectUri?: string,
    txnId?: string
  ): Promise<{ url: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appOAuth');
    const clientId = this.configService.getString('integrations.github.app.clientId');
    const appOAuthRedirectUri = this.configService.getString('integrations.github.app.oauthRedirectUri')
    // Minimal scopes needed for /user/installations and org discovery
    const scopes = ['read:user', 'read:org'].join(' ');

    const state = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, state, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      redirectUri: postConnectRedirectUri,
      txnId,
      type: "oauth"
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: appOAuthRedirectUri,
      scope: scopes,
      state,
      allow_signup: "true"
    });

    return { url: `https://github.com/login/oauth/authorize?${params.toString()}` };
  }

  async generateAppInstallationUrl(
    userId: string,
    postConnectRedirectUri?: string,
    txnId?: string
  ): Promise<{ url: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appInstall');
    const appSlug = this.configService.getString('integrations.github.app.appSlug');

    const state = randomBytes(16).toString("hex");
    await this.tempStateStore.createTempState(userId, state, {
      expiresAt: Date.now() + 10 * 60 * 1000,
      type: "app_installation",
      redirectUri: postConnectRedirectUri,
      txnId
    });

    return { url: `https://github.com/apps/${appSlug}/installations/new?state=${state}` };
  }

  async refreshOAuthToken(refreshToken: string): Promise<{ access_token: string, refresh_token?: string, expires_in?: number, scope?: string }> {
    requireGitHubIntegrationMethod(this.configService, 'appOAuth');
    const clientId = this.configService.getString("integrations.github.app.clientId");
    const clientSecret = this.configService.getString("integrations.github.app.clientSecret");

    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Accept": "application/json" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      })
    });

    const tokenData: any = await response.json();
    if (response.status === 400 || response.status === 401) {
      throw new OAuthRefreshRejectedError('provider_rejected_refresh');
    }
    if (!response.ok) {
      throw new Error("GitHub OAuth refresh provider is temporarily unavailable.");
    }
    if (!tokenData.access_token) {
      throw new Error("Failed to refresh GitHub OAuth access token.");
    }
    return tokenData;
  }

  async removeGithubIntegration(userId: string, accountUsername?: string): Promise<void> {
    // Remove only the integration for the specified account username
    const tokens = await this.tokenStore.findAllByUser(userId, 'github');
    if (!tokens || tokens.length === 0) {
      return;
    }

    if (accountUsername) {
      const token = tokens.find(t => t.providerAccountUsername === accountUsername);
      if (token && token.providerAccountId) {
        await this.tokenStore.deleteTokens(userId, 'github', token.providerAccountId);
      }
    } else {
      // Remove all integrations for this provider
      for (const token of tokens) {
        if (token.providerAccountId) {
          await this.tokenStore.deleteTokens(userId, 'github', token.providerAccountId);
        }
      }
    }
  }

  async getInstallationInfo(installationId: string | number): Promise<any> {
    const octokit = await this.getAppOctokit();
    const response = await octokit.request('GET /app/installations/{installation_id}', {
      installation_id: Number(installationId)
    });
    return response.data;
  }

  async getAppOctokit() {
    requireGitHubIntegrationMethod(this.configService, 'appSigner');
    const profile = await this.appProfiles?.resolve('interactive');
    const appId = profile?.appId ?? this.configService.getString('integrations.github.app.appId');
    const privateKey = profile?.privateKey
      ?? this.configService.getString('integrations.github.app.privateKey').replaceAll(String.raw`\n`, '\n');
    return new Octokit({
      authStrategy: createAppAuth,
      auth: {
        appId,
        privateKey,
      },
    });
  }

  async listGithubIntegrations(userId: string): Promise<{
    provider: string,
    accountUsername: string,
    connectedAt: Date,
    authType: string,
    providerAccountId: string
  }[]> {
    const tokens = await this.tokenStore.findAllByUser(userId, 'github');
    return tokens.map(t => ({
      provider: t.provider,
      accountUsername: t.providerAccountUsername,
      connectedAt: t.createdAt,
      authType: t.authType,
      providerAccountId: t.providerAccountId
    }));
  }

  private async getOctokit(
    userId: string,
    repository?: { owner: string; name: string },
    operation: GitHubInteractiveCredentialOperation = "list",
    installation?: { id: string; repositoryId: string },
  ): Promise<Octokit> {
    const credential = await this.interactiveCredentials.resolve({
      userId, repository, operation, ...(installation && { installation }),
    });
    return new Octokit({ auth: credential.token });
  }

  async getRepositoryList(userId: string): Promise<any> {
    const tokens = await this.tokenStore.getTokens(userId, 'github');
    const primary = tokens.find(token => token.isPrimary);
    if (primary?.authType === 'app_installation') {
      return this.getAppInstallationRepositoryList(userId);
    }
    const octokit = await this.getOctokit(userId);

    const response = await octokit.request('GET /user/repos', {
      visibility: 'all',
      affiliation: 'owner,collaborator,organization_member',
      per_page: 100,
      page: 1,
    });

    return response.data.map((repo: any) => ({
      id: repo.id,
      name: repo.name,
      fullName: repo.full_name,
      private: repo.private,
      htmlUrl: repo.html_url,
      description: repo.description,
      owner: repo.owner.login,
    }));
  }

  async getAppInstallationRepositoryList(userId: string): Promise<any[]> {
    const tokens = await this.tokenStore.getTokens(userId, 'github');
    const primary = tokens.find(t => t.isPrimary && t.authType === 'app_installation');
    if (!primary) {
      throw new Error("No primary GitHub App installation integration found for user.");
    }
    const octokit = await this.getOctokit(userId);
    const response = await octokit.request('GET /user/installations/{installation_id}/repositories', {
      installation_id: Number(primary.providerAccountId),
      per_page: 100,
      page: 1,
    });
    return response.data.repositories.map((repo: any) => ({
      id: repo.id,
      name: repo.name,
      fullName: repo.full_name,
      private: repo.private,
      htmlUrl: repo.html_url,
      description: repo.description,
      owner: repo.owner.login,
    }));
  }

  async getPublicRepositoryList(username: string, userId: string): Promise<any> {
    const octokit = await this.getOctokit(userId);
    const response = await octokit.request('GET /users/{username}/repos', {
      username,
      per_page: 100,
      page: 1,
    });

    return response.data.map((repo) => ({
      id: repo.id,
      name: repo.name,
      fullName: repo.full_name,
      private: repo.private,
      htmlUrl: repo.html_url,
      description: repo.description,
      owner: repo.owner.login,
    }));
  }

  async getRepositoryContents(params: { owner: string; repo: string; path: string }, userId: string) {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "read");
    const response = await octokit.request('GET /repos/{owner}/{repo}/contents/{path}', {
      owner: params.owner,
      repo: params.repo,
      path: params.path
    });
    const data = (response.data as any);
    const content = Buffer.from(data.content, 'base64').toString('utf-8');

    return content;
  }

  async createBranch(params: { owner: string; repo: string; branchName: string; sourceBranch: string }, userId: string) {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "write");

    // Get the SHA of the source branch
    const sourceBranchRef = await octokit.request('GET /repos/{owner}/{repo}/git/ref/heads/{branch}', {
      owner: params.owner,
      repo: params.repo,
      branch: params.sourceBranch
    });

    const sourceSha = sourceBranchRef.data.object.sha;

    // Create the new branch
    const newBranchRef = await octokit.request('POST /repos/{owner}/{repo}/git/refs', {
      owner: params.owner,
      repo: params.repo,
      ref: `refs/heads/${params.branchName}`,
      sha: sourceSha
    });

    return {
      ref: newBranchRef.data.ref,
      sha: newBranchRef.data.object.sha
    };
  }

  async openPullRequest(
    params: {
      owner: string,
      repo: string,
      title: string,
      body: string,
      head: string,
      base: string
    },
    userId: string
  ): ReturnType<Octokit["request"]> {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "write");
    return octokit.request('POST /repos/{owner}/{repo}/pulls', {
      owner: params.owner,
      repo: params.repo,
      title: params.title,
      body: params.body,
      head: params.head,
      base: params.base
    });
  }

  async getRepositoryInfo(params: { owner: string; repo: string }, userId: string) {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "read");
    const response = await octokit.request('GET /repos/{owner}/{repo}', {
      owner: params.owner,
      repo: params.repo
    });

    return {
      id: response.data.id,
      name: response.data.name,
      fullName: response.data.full_name,
      private: response.data.private,
      htmlUrl: response.data.html_url,
      description: response.data.description,
      owner: response.data.owner.login,
      defaultBranch: response.data.default_branch,
    };
  }

  async getIssues(params: { owner: string; repo: string }, userId: string): ReturnType<Octokit["request"]> {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "read");
    return octokit.request('GET /repos/{owner}/{repo}/issues', {
      owner: params.owner,
      repo: params.repo
    });
  }

  async checkBranchExists(params: { owner: string; repo: string; branch: string }, userId: string): Promise<{ exists: boolean; message: string }> {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "read");
    try {
      await octokit.request('GET /repos/{owner}/{repo}/branches/{branch}', {
        owner: params.owner,
        repo: params.repo,
        branch: params.branch
      });
      return { exists: true, message: `Branch ${params.branch} exists.` };
    } catch (error: any) {
      if (error.status === 404) {
        return { exists: false, message: `Branch ${params.branch} does not exist.` };
      }
      throw error;
    }
  }

  async getPullRequests(
    params: { owner: string; repo: string; state?: string; installationId?: string; repositoryId?: string },
    userId: string,
    signal?: AbortSignal,
  ) {
    const installation = reviewListScope(params);
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "read", installation);
    this.loggerService.info(`Getting pull requests for repo: ${params.repo}`);
    const pulls = [];
    const seen = new Set<string>();
    const precedingPages: string[][] = [];
    const readPage = (page: number) => octokit.request('GET /repos/{owner}/{repo}/pulls', {
      owner: params.owner,
      repo: params.repo,
      state: params.state as "all" | "open" | "closed" | undefined,
      per_page: 100,
      page,
      request: { signal },
    });
    const hasNext = (link?: string) => /;\s*rel="next"/.test(link ?? '');

    for (let page = 1; ; page++) {
      const response = await readPage(page);

      for (const pr of response.data) {
        if (!pr.node_id || seen.has(pr.node_id)) {
          throw new Error('GitHub returned an incomplete or changing pull request list.');
        }

        seen.add(pr.node_id);
        pulls.push({
          id: pr.node_id,
          number: pr.number,
          htmlUrl: pr.html_url,
          url: pr.url,
          title: pr.title,
          commitsUrl: pr.commits_url,
          state: pr.state,
          ...(installation && { reviewTarget: listReviewTarget(params, installation, pr) }),
        });
      }

      if (!hasNext(response.headers.link)) break;
      if (response.data.length === 0) throw new Error('GitHub returned an empty intermediate pull request page.');
      precedingPages.push(response.data.map(pr => pr.node_id));
    }

    // Offset pagination can skip an existing PR when an earlier PR closes between reads.
    // Verify the page boundaries before publishing this observation as a new checkpoint.
    for (const [index, expected] of precedingPages.entries()) {
      const response = await readPage(index + 1);
      if (!hasNext(response.headers.link) || response.data.length !== expected.length ||
          response.data.some((pr, position) => pr.node_id !== expected[position])) {
        throw new Error('GitHub returned an incomplete or changing pull request list.');
      }
    }

    return pulls;
  }

  async uploadFile(
    params: {
      owner: string;
      repo: string;
      path: string;
      message: string;
      content: string;
      branch?: string
    },
    userId: string,
    context?: ToolExecutionContext,
  ) {
    const repository = repositoryFrom(params);
    const commitMessage = validateCommitMessage(params.message);
    const runId = context?.runId;
    if (!runId) {
      throw new Error("GitHub file commits require an owning Run");
    }
    const identity = await this.commitIdentities.resolve({ userId, repository });
    const octokit = await this.getOctokit(userId, repository, "write");

    if (params.branch) {
      const branchExists = await this.checkBranchExists({ owner: params.owner, repo: params.repo, branch: params.branch }, userId);
      if (!branchExists.exists) {
        throw new Error(`Branch ${params.branch} does not exist. Please create it first.`);
      }
    }

    const base64Content = Buffer.from(params.content).toString('base64');

    try {
      const response = await octokit.request('PUT /repos/{owner}/{repo}/contents/{path}', {
        owner: params.owner,
        repo: params.repo,
        path: params.path,
        message: buildCommitMessage(commitMessage, identity.human, runId, this.runUrl(context)),
        ...(params.branch ? { branch: params.branch } : {}),
        content: base64Content,
        author: identity.app,
        committer: identity.app,
        headers: {
          'X-GitHub-Api-Version': '2022-11-28'
        }
      });

      if (response.status !== 201 || !response.data.content) throw new Error("invalid_upload_response");

      return {
        name: response.data.content.name,
        path: response.data.content.path,
        htmlUrl: response.data.content.html_url
      }
    } catch (error) {
      this.loggerService.warn("[GithubService] File upload failed", {
        category: "provider_or_repository",
        hasBranch: Boolean(params.branch),
      });
      throw new Error(
        "GitHub file upload failed; verify the repository, branch, and connected account access",
        { cause: error },
      );
    }
  }

  async getPullRequest(
    params: { owner: string; repo: string; pull_request_number: number },
    userId: string
  ) {
    try {
      const octokit = await this.getOctokit(userId, repositoryFrom(params), "read");
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
        owner: params.owner,
        repo: params.repo,
        pull_number: params.pull_request_number,
      });
      return { url: data.url, body: data.body, title: data.title, commitsUrl: data.commits_url, state: data.state };
    } catch (error) {
      if (error instanceof GitHubInteractiveCredentialError) {
        throw new ToolExecutionFailure("github_" + error.code, false, "not_executed",
          "Could not read this pull request using the connected GitHub account.", { cause: error });
      }
      if (error instanceof Error && "status" in error && error.status === 404) {
        throw new ToolExecutionFailure("github_pull_request_unavailable", false, "not_executed",
          "The pull request could not be found using the connected GitHub account.", { cause: error });
      }
      throw error;
    }
  }

  async createUserRepository(params: { name: string; description: string }, userId: string) {
    const octokit = await this.getOctokit(userId, undefined, "write");
    const response = await octokit.request('POST /user/repos', {
      name: params.name,
      description: params.description,
      private: true,
      is_template: false,
      headers: {
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });

    if (!(response.status === 201)) {
      throw new Error(`Failed to create repository: ${response.status}`);
    }

    return {
      fullName: response.data.full_name,
      htmlUrl: response.data.html_url,
      cloneUrl: response.data.clone_url
    }
  }

  async createOrgRepository(params: { org: string; name: string; description: string }, userId: string) {
    const octokit = await this.getOctokit(userId, undefined, "write");

    const response = await octokit.request('POST /orgs/{org}/repos', {
      org: params.org,
      name: params.name,
      description: params.description,
      private: true, // Always private
      headers: {
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });

    if (response.status !== 201) {
      throw new Error(`Failed to create repository: ${response.status}`);
    }

    return {
      fullName: response.data.full_name,
      htmlUrl: response.data.html_url,
      cloneUrl: response.data.clone_url
    };
  }

  async getPullRequestFiles(
    params: { owner: string; repo: string; pull_request_number: number },
    userId: string
  ) {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "read");
    const response = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_request_number}/files', {
      owner: params.owner,
      repo: params.repo,
      pull_request_number: params.pull_request_number
    });

    return response.data.map((file: any) => {
      return {
        sha: file.sha,
        filename: file.filename,
        status: file.status,
        rawContentUrl: file.raw_url,
        additions: file.additions,
        deletions: file.deletions,
        changes: file.changes,
        patch: file.patch
      }
    });
  }

  async createPrReviewComment(
    params: {
      owner: string;
      repo: string;
      pull_request_number: number;
      body: string;
      sha: string;
      path: string;
      line?: number;
      startLine?: number;
    },
    userId: string
  ) {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "write");

    // The sha associated with the file changed is not the commit sha in the PR
    // The idea is that we need to find the commit sha that changed the file
    // and then leave a comment on that commit

    // This can be done by getting the commits in the PR and then finding the commit
    // starting from the last commit, and matching the file sha in changed files with the sha
    // being passed in
    const commitsResponse = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/commits', {
      owner: params.owner,
      repo: params.repo,
      pull_number: params.pull_request_number,
    });

    // Iterate through the commits in reverse order (most recent first)
    for (const commit of commitsResponse.data.reverse()) {
      const commitResponse = await octokit.request('GET /repos/{owner}/{repo}/commits/{ref}', {
        owner: params.owner,
        repo: params.repo,
        ref: commit.sha,
      });

      const files = commitResponse.data.files;
      const modifiedFile = files?.find((file: any) => file.filename === params.path && file.sha === params.sha);

      if (modifiedFile) {
        const commitSha = commit.sha;

        const response = await octokit.request('POST /repos/{owner}/{repo}/pulls/{pull_number}/comments', {
          owner: params.owner,
          repo: params.repo,
          pull_number: params.pull_request_number,
          body: params.body,
          commit_id: commitSha,
          path: params.path,
          side: 'RIGHT',
          line: params.line,
          start_side: 'RIGHT',
          start_line: params.startLine,
        });

        if (response.status !== 201) {
          throw new Error(`Failed to create PR review comment: ${response.status}`);
        }

        return {
          id: response.data.id,
          body: response.data.body,
          url: response.data.url,
        };
      }
    }

    throw new Error(`No relevant commit found for the specified file to leave a comment on: ${params.path}.`);
  }

  async listPullRequestCommits(
    params: { owner: string; repo: string; pull_request_number: number },
    userId: string
  ) {

    const octokit = await this.getOctokit(userId, repositoryFrom(params), "read");
    const response = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/commits', {
      owner: params.owner,
      repo: params.repo,
      pull_number: params.pull_request_number,
      headers: {
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });

    return response.data.map((commit: any) => {
      return {
        sha: commit.sha,
        commit: commit.commit
      }
    });
  }

  async getCommit(params: { owner: string; repo: string; sha: string }, userId: string) {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "read");
    const response = await octokit.request('GET /repos/{owner}/{repo}/commits/{sha}', {
      owner: params.owner,
      repo: params.repo,
      sha: params.sha
    });

    return {
      sha: response.data.sha,
      commit: response.data.commit,
      url: response.data.url,
      stats: response.data.stats,
      files: response.data.files
    }
  }

  async createReviewWithSuggestions(
    params: {
      owner: string;
      repo: string;
      pull_request_number: number;
      body: string;
      comments: any[];
    },
    userId: string
  ) {
    const octokit = await this.getOctokit(userId, repositoryFrom(params), "write");
    const response = await octokit.request('POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews', {
      owner: params.owner,
      repo: params.repo,
      pull_number: params.pull_request_number,
      body: params.body,
      event: 'COMMENT',
      comments: params.comments
    });

    if (response.status !== 200) {
      throw new Error(`Failed to create review with suggestions: ${response.status}`);
    }

    return {
      id: response.data.id,
      body: response.data.body,
      url: response.data.html_url
    }
  }

  async getDataFromContentUrl(params: { url: string }, userId: string) {
    const repository = repositoryFromGitHubApiUrl(params.url);
    const octokit = await this.getOctokit(userId, repository, "read");
    const response = await octokit.request('GET ${contentsUrl}', {
      contentsUrl: params.url
    });

    if (response.status !== 200) {
      throw new Error(`Failed to fetch data from content url: ${response.status}`);
    }

    const content = Buffer.from(response.data.content, 'base64').toString('utf-8');
    return content;
  }

  async fetchUserInstallations(accessToken: string): Promise<any[]> {
    try {
      const installationsResponse = await fetch("https://api.github.com/user/installations", {
        headers: { Authorization: `Bearer ${accessToken}` }
      });

      if (!installationsResponse.ok) {
        this.loggerService.warn("[GitHubService] Installation discovery rejected", {
          statusCategory: installationsResponse.status === 401 || installationsResponse.status === 403
            ? "authorization"
            : "provider",
        });
        throw new Error("GitHub installation discovery failed");
      }
      
      const installationsData: any = await installationsResponse.json();

      return (installationsData.installations || []).map((inst: any) => ({
        id: inst.id,
        accountLogin: inst.account?.login,
        accountType: inst.account?.type,
        accountId: inst.account?.id,
        permissions: inst.permissions,
        appId: inst.app_id,
        targetType: inst.target_type
      }));
    } catch (error: any) {
      this.loggerService.warn("[GitHubService] Installation discovery failed", { category: "provider" });
      throw new Error("GitHub installation discovery failed", { cause: error });
    }
  }

  async exchangeAppOAuthCodeForToken(
    code: string,
    state: string,
    clientId: string,
    clientSecret: string,
    redirectUri: string
  ): Promise<any> {
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Accept": "application/json" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        state
      })
    });
    return await response.json();
  }

  async fetchUserInfo(accessToken: string): Promise<any> {
    const response = await fetch("https://api.github.com/user", {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    return await response.json();
  }

  private runUrl(context?: ToolExecutionContext): string | undefined {
    const conversationId = context?.conversation?.id;
    if (!conversationId) return undefined;
    const frontendBaseUrl = trimTrailingSlashes(this.configService.getString("frontendBaseUrl"));
    return `${frontendBaseUrl}/conversations/${encodeURIComponent(conversationId)}`;
  }
}

function reviewListScope(params: { installationId?: string; repositoryId?: string }) {
  if (params.installationId === undefined && params.repositoryId === undefined) return undefined;
  return {
    id: githubDatabaseId.parse(params.installationId),
    repositoryId: githubDatabaseId.parse(params.repositoryId),
  };
}

function listReviewTarget(
  requested: { owner: string; repo: string },
  installation: { id: string; repositoryId: string },
  pr: {
    number: number;
    base: { repo: { id: number; full_name: string } | null };
    head: { sha: string };
  },
) {
  const repository = pr.base.repo;
  const requestedName = `${requested.owner}/${requested.repo}`.toLowerCase();
  if (
    !repository || String(repository.id) !== installation.repositoryId ||
    repository.full_name.toLowerCase() !== requestedName
  ) {
    throw new Error("The pull request list no longer belongs to the selected repository.");
  }
  return githubPullRequestRef.parse({
    installationId: installation.id,
    repositoryId: installation.repositoryId,
    repository: repository.full_name,
    number: pr.number,
    headSha: pr.head.sha,
  });
}

function repositoryFrom(params: { owner: string; repo: string }): { owner: string; name: string } {
  return { owner: params.owner, name: params.repo };
}

function validateCommitMessage(value: string): string {
  const message = value.trim();
  if (!message || message.length > MAX_COMMIT_MESSAGE_LENGTH) {
    throw new Error("GitHub commit message must contain between 1 and 4096 characters");
  }
  if ([...message].some(isUnsupportedCommitCharacter)) {
    throw new Error("GitHub commit message contains unsupported control characters");
  }
  if (message.split(/\r?\n/).some(line => RESERVED_COMMIT_TRAILER.test(line.trim()))) {
    throw new Error("GitHub commit message contains reserved GAIA provenance trailers");
  }
  return message;
}

function isUnsupportedCommitCharacter(value: string): boolean {
  const code = value.charCodeAt(0);
  return code === 127 || (code < 32 && code !== 9 && code !== 10 && code !== 13);
}

function buildCommitMessage(
  message: string,
  human: { name: string; email: string },
  runId: string,
  runUrl?: string,
): string {
  return [
    message,
    "",
    `Co-authored-by: ${human.name} <${human.email}>`,
    `GAIA-Run-Id: ${runId}`,
    ...(runUrl ? [`GAIA-Run-URL: ${runUrl}`] : []),
  ].join("\n");
}

function repositoryFromGitHubApiUrl(value: string): { owner: string; name: string } {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid GitHub content URL");
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (url.protocol !== "https:"
    || url.hostname !== "api.github.com"
    || url.port
    || url.username
    || url.password
    || url.hash
    || url.pathname.includes("%")
    || segments[0] !== "repos"
    || segments[3] !== "contents"
    || !segments[1]
    || !segments[2]
    || !/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(segments[1])
    || !/^[A-Za-z0-9._-]{1,100}$/.test(segments[2])) {
    throw new Error("Invalid GitHub content URL");
  }
  return { owner: segments[1], name: segments[2] };
}
