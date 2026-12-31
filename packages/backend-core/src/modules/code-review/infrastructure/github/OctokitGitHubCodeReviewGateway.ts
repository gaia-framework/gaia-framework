import { createHash } from "node:crypto";
import { Octokit } from "octokit";
import { inject, injectable } from "inversify";
import type { GitHubInstallationTokenProvider } from "../../../../shared/integrations/github/GitHubInstallationTokenProvider.js";
import type { GitHubAppProfileResolver } from "../../../../shared/integrations/github/GitHubAppProfile.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { ProposedCodeReviewFinding } from "../../domain/models/CodeReviewFinding.js";
import type { CodeReviewReport } from "../../domain/models/CodeReview.js";
import type { CodeReviewRepositorySettings } from "../../domain/ports/CodeReviewRepository.js";
import type { CodeReviewGitHubInstallationService } from "../../application/ports/CodeReviewGitHubInstallationService.js";
import { CodeReviewApplicationTypes } from "../../application/di/types.js";
import type {
  CodeReviewPublicationCoverage,
  GitHubChangedFile,
  GitHubCheckReference,
  GitHubCodeReviewGateway,
  GitHubPullRequestSnapshot,
  GitHubReviewSource,
  GitHubRepositoryInstructionSource,
  GitHubSourceReadOptions,
} from "../../application/ports/GitHubCodeReviewGateway.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";

const API_VERSION_HEADERS = { "X-GitHub-Api-Version": "2022-11-28" };
const CHECK_NAME = "GAIA Code Review";
const MAX_IMMUTABLE_TREE_CACHE_ENTRIES = 4;
const MAX_DIRECT_TREE_CACHE_ENTRIES = 128;
const MAX_GIT_PATH_SEGMENTS = 256;
interface ImmutableTreeEntryIdentity {
  readonly mode: string;
  readonly sha?: string;
  readonly size?: number;
}
interface ImmutableTreeSnapshot {
  readonly rootTreeSha: string;
  readonly entries: ReadonlyMap<string, ImmutableTreeEntryIdentity>;
  readonly truncated: boolean;
}
interface ImmutableDirectTreeEntry extends ImmutableTreeEntryIdentity {
  readonly path: string;
  readonly type: string;
}
export const CODE_REVIEW_REREVIEW_ACTION = Object.freeze({
  label: "Re-review",
  description: "Run GAIA again on this pull request.",
  identifier: "gaia_rereview",
});

@injectable()
export class OctokitGitHubCodeReviewGateway implements GitHubCodeReviewGateway {
  private readonly immutableTreeCache = new Map<
    string,
    Promise<ImmutableTreeSnapshot>
  >();
  private readonly directTreeCache = new Map<string, Promise<readonly ImmutableDirectTreeEntry[]>>();

  constructor(
    @inject(SharedTypes.GitHubInstallationTokenProvider)
    private readonly tokens: GitHubInstallationTokenProvider,
    @inject(CodeReviewApplicationTypes.CodeReviewGitHubInstallationService)
    private readonly installations: CodeReviewGitHubInstallationService,
    @inject(SharedTypes.GitHubAppProfileResolver)
    private readonly profiles: GitHubAppProfileResolver,
  ) {}

  async listAccessibleRepositories(appProfile: string, installationId: string) {
    const token = await this.tokens.createToken({
      appProfile,
      installationId,
      permissions: { metadata: "read" },
    });
    const octokit = new Octokit({ auth: token.token });
    const repositories: Array<{
      repositoryId: string;
      owner: string;
      name: string;
      private: boolean;
    }> = [];
    for (let page = 1; ; page += 1) {
      const response = await octokit.request("GET /installation/repositories", {
        per_page: 100,
        page,
        headers: API_VERSION_HEADERS,
      });
      repositories.push(...response.data.repositories.map(repository => ({
        repositoryId: String(repository.id),
        owner: repository.owner.login,
        name: repository.name,
        private: repository.private,
      })));
      if (response.data.repositories.length < 100) break;
    }
    return Object.freeze(repositories);
  }

  async getPullRequest(
    settings: CodeReviewRepositorySettings,
    pullRequestNumber: number,
  ): Promise<GitHubPullRequestSnapshot> {
    const octokit = await this.getOctokit(settings, { contents: "read", pull_requests: "write", checks: "write" });
    const response = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
      owner: settings.owner,
      repo: settings.name,
      pull_number: pullRequestNumber,
      headers: API_VERSION_HEADERS,
    });
    if (String(response.data.base.repo.id) !== settings.repositoryId) {
      throw new Error("Pull request repository does not match its enabled binding");
    }
    const authorLogin = response.data.user?.login;
    if (!authorLogin) {
      throw new Error("Pull request author identity is unavailable");
    }
    const comparison = await octokit.request("GET /repos/{owner}/{repo}/compare/{basehead}", {
      owner: settings.owner,
      repo: settings.name,
      basehead: `${response.data.base.sha}...${response.data.head.sha}`,
      headers: API_VERSION_HEADERS,
    });
    return Object.freeze({
      repositoryId: String(response.data.base.repo.id),
      repositoryOwner: settings.owner,
      repositoryName: settings.name,
      headRepositoryId: String(response.data.head.repo?.id ?? response.data.base.repo.id),
      headRepositoryOwner: response.data.head.repo?.owner.login ?? settings.owner,
      headRepositoryName: response.data.head.repo?.name ?? settings.name,
      pullRequestNumber,
      authorLogin,
      state: response.data.state === "open" ? "open" : "closed",
      draft: Boolean(response.data.draft),
      baseRevision: response.data.base.sha.toLowerCase(),
      headRevision: response.data.head.sha.toLowerCase(),
      mergeBaseRevision: comparison.data.merge_base_commit.sha.toLowerCase(),
      title: response.data.title,
      body: response.data.body ?? "",
      changedFileCount: response.data.changed_files,
    });
  }

  async listChangedFiles(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
  ): Promise<readonly GitHubChangedFile[]> {
    if (snapshot.changedFileCount > 3_000) {
      throw new CodeReviewValidationError("GitHub cannot enumerate more than 3,000 changed pull-request files");
    }
    const octokit = await this.getOctokit(settings, { contents: "read", pull_requests: "write" });
    const files: GitHubChangedFile[] = [];
    for (let page = 1; ; page += 1) {
      const response = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}/files", {
        owner: settings.owner,
        repo: settings.name,
        pull_number: snapshot.pullRequestNumber,
        per_page: 100,
        page,
        headers: API_VERSION_HEADERS,
      });
      for (const file of response.data) {
        files.push(Object.freeze({
          path: file.filename,
          previousPath: file.previous_filename,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          changes: file.changes,
          patch: file.patch,
          blobSha: file.sha ?? "",
        }));
      }
      if (files.length >= snapshot.changedFileCount || response.data.length < 100) break;
    }
    if (files.length !== snapshot.changedFileCount) {
      throw new CodeReviewValidationError("GitHub changed-file enumeration is incomplete");
    }
    const current = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
      owner: settings.owner,
      repo: settings.name,
      pull_number: snapshot.pullRequestNumber,
      headers: API_VERSION_HEADERS,
    });
    if (String(current.data.base.repo.id) !== snapshot.repositoryId
      || current.data.base.sha.toLowerCase() !== snapshot.baseRevision
      || current.data.head.sha.toLowerCase() !== snapshot.headRevision
      || current.data.changed_files !== snapshot.changedFileCount) {
      throw new CodeReviewValidationError("Pull-request revisions changed during file enumeration");
    }
    return Object.freeze(files);
  }

  async readChangedFile(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    file: GitHubChangedFile,
    options: GitHubSourceReadOptions = {},
  ): Promise<GitHubReviewSource> {
    const octokit = await this.getOctokit(settings, { contents: "read" });
    const basePath = file.previousPath ?? file.path;
    if (options.maximumBytes !== undefined) {
      const preflight = await this.inspectChangedFile(octokit, settings, snapshot, file, basePath);
      if (preflight.exclusionReason) {
        return Object.freeze({
          path: file.path,
          binary: false,
          exclusionReason: preflight.exclusionReason,
          sizeBytes: 0,
        });
      }
      if (preflight.sizeBytes > options.maximumBytes) {
        throw new CodeReviewValidationError("Eligible source exceeds the remaining configured review limit");
      }
    }
    const [base, head] = await Promise.all([
      file.status === "added"
        ? Promise.resolve(undefined)
        : this.readFileAtRevision(octokit, settings, basePath, snapshot.mergeBaseRevision, {
          validateTreeIdentity: true,
        }),
      file.status === "removed"
        ? Promise.resolve(undefined)
        : this.readHeadBlob(octokit, settings, snapshot, file),
    ]);
    const binary = Boolean(base?.binary || head?.binary);
    return Object.freeze({
      path: file.path,
      baseContent: base?.text,
      headContent: head?.text,
      baseBlobSha: base?.sha,
      headBlobSha: head?.sha ?? file.blobSha,
      binary,
      exclusionReason: base?.exclusionReason ?? head?.exclusionReason,
      sizeBytes: (base?.size ?? 0) + (head?.size ?? 0),
    });
  }

  private async inspectChangedFile(
    baseOctokit: Octokit,
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    file: GitHubChangedFile,
    basePath: string,
  ): Promise<{ readonly sizeBytes: number; readonly exclusionReason?: "symlink" | "submodule" }> {
    const [base, head] = await Promise.all([
      file.status === "added"
        ? Promise.resolve(undefined)
        : this.readPathIdentityAtRevision(baseOctokit, settings, basePath, snapshot.mergeBaseRevision),
      file.status === "removed"
        ? Promise.resolve(undefined)
        : this.readHeadPathIdentity(baseOctokit, settings, snapshot, file),
    ]);
    const exclusionReason = resolveTreeExclusion(base) ?? resolveTreeExclusion(head);
    if (exclusionReason) return { sizeBytes: 0, exclusionReason };
    return { sizeBytes: requireBlobSize(base) + requireBlobSize(head) };
  }

  async readBaseRevisionInstruction(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    path: string,
    maximumBytes: number,
  ): Promise<GitHubRepositoryInstructionSource | undefined> {
    const octokit = await this.getOctokit(settings, { contents: "read" });
    try {
      const identity = await this.readPathIdentityAtRevision(
        octokit,
        settings,
        path,
        snapshot.baseRevision,
      );
      if (requireBlobSize(identity) > maximumBytes) {
        throw new Error("Repository instruction file exceeds the configured limit");
      }
      const source = await this.readFileAtRevision(octokit, settings, path, snapshot.baseRevision, {
        expectedBlobSha: identity.sha,
        maximumBytes,
      });
      return Object.freeze({
        path,
        content: source.text,
        binary: source.binary || Boolean(source.exclusionReason),
        sizeBytes: source.size,
        blobSha: source.sha,
      });
    } catch (error) {
      if (isMissingImmutableTreePath(error)) return undefined;
      throw error;
    }
  }

  async createOrRecoverCheck(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    reviewId: string,
  ): Promise<GitHubCheckReference> {
    const octokit = await this.getOctokit(settings, { checks: "write", contents: "read" });
    const recovered = await this.findCheckRun(octokit, settings, snapshot.headRevision, reviewId);
    if (recovered) return Object.freeze({ id: String(recovered.id), url: recovered.html_url ?? undefined });
    const created = await octokit.request("POST /repos/{owner}/{repo}/check-runs", {
      owner: settings.owner,
      repo: settings.name,
      name: CHECK_NAME,
      head_sha: snapshot.headRevision,
      status: "in_progress",
      external_id: reviewId,
      output: {
        title: CHECK_NAME,
        summary: "GAIA is reviewing this immutable pull-request revision.",
      },
      headers: API_VERSION_HEADERS,
    });
    return Object.freeze({ id: String(created.data.id), url: created.data.html_url ?? undefined });
  }

  private async findCheckRun(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    revision: string,
    reviewId: string,
  ) {
    for (let page = 1; ; page += 1) {
      const listed = await octokit.request("GET /repos/{owner}/{repo}/commits/{ref}/check-runs", {
        owner: settings.owner,
        repo: settings.name,
        ref: revision,
        check_name: CHECK_NAME,
        filter: "all",
        per_page: 100,
        page,
        headers: API_VERSION_HEADERS,
      });
      const recovered = listed.data.check_runs.find(check => check.external_id === reviewId);
      if (recovered || listed.data.check_runs.length < 100) return recovered;
    }
  }

  async publishReview(input: {
    settings: CodeReviewRepositorySettings;
    snapshot: GitHubPullRequestSnapshot;
    reviewId: string;
    findings: readonly ProposedCodeReviewFinding[];
    report: CodeReviewReport;
    files: readonly import("../../domain/ports/CodeReviewRepository.js").PersistedCodeReviewFile[];
    coverage: CodeReviewPublicationCoverage;
    checkRunId: string;
    dryRun: boolean;
  }): Promise<{ reviewUrl?: string }> {
    if (input.dryRun) return {};
    const octokit = await this.getOctokit(input.settings, { checks: "write", pull_requests: "write" });
    const marker = `<!-- gaia-code-review:${input.reviewId} -->`;
    const comments = input.findings
      .filter(finding => finding.location.kind === "inline")
      .slice(0, input.settings.policy.limits.maximumInlineComments)
      .map(finding => ({
        path: finding.location.path!,
        line: finding.location.line!,
        side: finding.location.side ?? "RIGHT",
        ...(finding.location.startLine ? {
          start_line: finding.location.startLine,
          start_side: finding.location.side ?? "RIGHT",
        } : {}),
        body: renderFinding(finding),
      }));
    const body = renderCodeReviewSummary(
      input.report,
      input.findings,
      input.files,
      input.coverage,
      marker,
      input.settings.policy.limits.maximumReviewBodyCharacters,
      input.settings.policy.limits.maximumInlineComments,
    );
    const appSlug = (await this.profiles.resolve(input.settings.appProfile)).appSlug;
    if (!appSlug) throw new Error("Code-review GitHub App profile is missing appSlug");
    const existing = await this.findPublishedReview(octokit, input.settings, input.snapshot, marker, appSlug);
    let reviewUrl = existing?.html_url ?? undefined;
    if (!existing) {
      const response = await octokit.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
        owner: input.settings.owner,
        repo: input.settings.name,
        pull_number: input.snapshot.pullRequestNumber,
        commit_id: input.snapshot.headRevision,
        event: "COMMENT",
        body,
        comments,
        headers: API_VERSION_HEADERS,
      });
      reviewUrl = response.data.html_url ?? undefined;
    }
    const hasBlocking = input.settings.policy.mode === "blocking"
      && input.findings.some(finding => finding.severity === "critical" || finding.severity === "high");
    const conclusion = resolveCheckConclusion(hasBlocking, input.findings.length);
    await octokit.request("PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}", {
      owner: input.settings.owner,
      repo: input.settings.name,
      check_run_id: parseNumericId(input.checkRunId, "check run"),
      status: "completed",
      conclusion,
      output: {
        title: CHECK_NAME,
        summary: body.replaceAll(marker, "").trim().slice(0, 65_535),
      },
      actions: [CODE_REVIEW_REREVIEW_ACTION],
      headers: API_VERSION_HEADERS,
    });
    return { reviewUrl };
  }

  async cancelCheck(input: {
    settings: CodeReviewRepositorySettings;
    checkRunId: string;
    reason: "cancelled" | "superseded";
  }): Promise<void> {
    const octokit = await this.getOctokit(input.settings, { checks: "write" });
    await octokit.request("PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}", {
      owner: input.settings.owner,
      repo: input.settings.name,
      check_run_id: parseNumericId(input.checkRunId, "check run"),
      status: "completed",
      conclusion: "cancelled",
      output: {
        title: CHECK_NAME,
        summary: input.reason === "superseded"
          ? "This review was superseded by a newer revision."
          : "This review was cancelled.",
      },
      headers: API_VERSION_HEADERS,
    });
  }

  async completeCheck(input: {
    settings: CodeReviewRepositorySettings;
    checkRunId: string;
    conclusion: "action_required" | "cancelled";
    summary: string;
  }): Promise<void> {
    const octokit = await this.getOctokit(input.settings, { checks: "write" });
    await octokit.request("PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}", {
      owner: input.settings.owner,
      repo: input.settings.name,
      check_run_id: parseNumericId(input.checkRunId, "check run"),
      status: "completed",
      conclusion: input.conclusion,
      output: {
        title: CHECK_NAME,
        summary: input.summary.slice(0, 65_535),
      },
      actions: [CODE_REVIEW_REREVIEW_ACTION],
      headers: API_VERSION_HEADERS,
    });
  }

  private async getOctokit(
    settings: CodeReviewRepositorySettings,
    permissions: Readonly<Record<string, "read" | "write">>,
  ): Promise<Octokit> {
    const token = await this.tokens.createToken({
      appProfile: settings.appProfile,
      installationId: settings.installationId,
      repositoryIds: [settings.repositoryId],
      permissions,
    });
    return new Octokit({ auth: token.token });
  }

  private async readFileAtRevision(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    path: string,
    revision: string,
    options: {
      readonly expectedBlobSha?: string;
      readonly validateTreeIdentity?: boolean;
      readonly maximumBytes?: number;
    } = {},
  ): Promise<{ text?: string; binary: boolean; size: number; sha: string; exclusionReason?: "symlink" | "submodule" }> {
    const response = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", {
      owner: settings.owner,
      repo: settings.name,
      path,
      ref: revision,
      headers: API_VERSION_HEADERS,
    });
    if (Array.isArray(response.data)) {
      throw new TypeError("Changed path is not a canonical file");
    }
    if (response.data.type === "symlink") {
      return { binary: false, size: 0, sha: response.data.sha, exclusionReason: "symlink" };
    }
    if ("submodule_git_url" in response.data && response.data.submodule_git_url) {
      return { binary: false, size: 0, sha: response.data.sha, exclusionReason: "submodule" };
    }
    if (response.data.type !== "file") throw new TypeError("Changed path is not a canonical file");
    if (options.maximumBytes !== undefined && response.data.size > options.maximumBytes) {
      throw new Error("Repository instruction file exceeds the configured limit");
    }
    if (options.validateTreeIdentity
      || (options.expectedBlobSha && response.data.sha !== options.expectedBlobSha)) {
      const identity = await this.readPathIdentityAtRevision(octokit, settings, path, revision);
      if (identity.mode === "120000") {
        return { binary: false, size: 0, sha: identity.sha ?? response.data.sha, exclusionReason: "symlink" };
      }
      if (identity.mode === "160000") {
        return { binary: false, size: 0, sha: identity.sha ?? response.data.sha, exclusionReason: "submodule" };
      }
      if (identity.sha && identity.sha !== response.data.sha) {
        throw new Error("Contents API source does not match the immutable Git tree");
      }
    }
    const content = "content" in response.data ? response.data.content : "";
    const bytes = content
      ? Buffer.from(content, "base64")
      : await this.readBlob(octokit, settings.owner, settings.name, response.data.sha);
    const binary = hasBinaryContent(bytes);
    return {
      text: binary ? undefined : bytes.toString("utf8"),
      binary,
      size: response.data.size,
      sha: response.data.sha,
    };
  }

  private async readHeadBlob(
    baseOctokit: Octokit,
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    file: GitHubChangedFile,
  ): Promise<{ text?: string; binary: boolean; size: number; sha: string; exclusionReason?: "symlink" | "submodule" }> {
    if (!/^[a-f0-9]{40}$/i.test(file.blobSha)) {
      throw new Error("Changed file is missing its canonical Git blob SHA");
    }
    try {
      const source = await this.readFileAtRevision(
        baseOctokit,
        settings,
        file.path,
        snapshot.headRevision,
        { expectedBlobSha: file.blobSha },
      );
      if (source.sha !== file.blobSha) throw new Error("Head source does not match the changed-file blob");
      return source;
    } catch (error) {
      if (!isNotFound(error) || snapshot.headRepositoryId === settings.repositoryId) throw error;
    }

    try {
      const identity = await this.readPathIdentityAtRevision(
        baseOctokit,
        settings,
        file.path,
        snapshot.headRevision,
      );
      assertExpectedBlobIdentity(identity, file.blobSha);
      const exclusionReason = resolveTreeExclusion(identity);
      if (exclusionReason) {
        return { binary: false, size: 0, sha: identity.sha ?? file.blobSha, exclusionReason };
      }
      const bytes = await this.readBlob(baseOctokit, settings.owner, settings.name, file.blobSha);
      const binary = hasBinaryContent(bytes);
      return {
        text: binary ? undefined : bytes.toString("utf8"),
        binary,
        size: bytes.length,
        sha: file.blobSha,
      };
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }

    const headInstallation = await this.installations.requireRepositoryAccess(
      settings.appProfile,
      snapshot.headRepositoryOwner,
      snapshot.headRepositoryName,
    );
    if (headInstallation.permissions.contents !== "read" && headInstallation.permissions.contents !== "write") {
      throw new Error("GitHub App installation lacks repository contents access");
    }
    const token = await this.tokens.createToken({
      appProfile: settings.appProfile,
      installationId: headInstallation.providerInstallationId,
      repositoryIds: [snapshot.headRepositoryId],
      permissions: { contents: "read" },
    });
    const headOctokit = new Octokit({ auth: token.token });
    const headSettings = {
      ...settings,
      repositoryId: snapshot.headRepositoryId,
      owner: snapshot.headRepositoryOwner,
      name: snapshot.headRepositoryName,
    };
    const source = await this.readFileAtRevision(
      headOctokit,
      headSettings,
      file.path,
      snapshot.headRevision,
      { expectedBlobSha: file.blobSha },
    );
    if (source.sha !== file.blobSha) throw new Error("Fork source does not match the changed-file blob");
    return source;
  }

  private async readHeadPathIdentity(
    baseOctokit: Octokit,
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    file: GitHubChangedFile,
  ): Promise<ImmutableTreeEntryIdentity> {
    try {
      const identity = await this.readPathIdentityAtRevision(
        baseOctokit,
        settings,
        file.path,
        snapshot.headRevision,
      );
      assertExpectedBlobIdentity(identity, file.blobSha);
      return identity;
    } catch (error) {
      if (!isNotFound(error) || snapshot.headRepositoryId === settings.repositoryId) throw error;
    }
    const headInstallation = await this.installations.requireRepositoryAccess(
      settings.appProfile,
      snapshot.headRepositoryOwner,
      snapshot.headRepositoryName,
    );
    if (headInstallation.permissions.contents !== "read" && headInstallation.permissions.contents !== "write") {
      throw new Error("GitHub App installation lacks repository contents access");
    }
    const token = await this.tokens.createToken({
      appProfile: settings.appProfile,
      installationId: headInstallation.providerInstallationId,
      repositoryIds: [snapshot.headRepositoryId],
      permissions: { contents: "read" },
    });
    const headSettings = {
      ...settings,
      repositoryId: snapshot.headRepositoryId,
      owner: snapshot.headRepositoryOwner,
      name: snapshot.headRepositoryName,
    };
    const identity = await this.readPathIdentityAtRevision(
      new Octokit({ auth: token.token }),
      headSettings,
      file.path,
      snapshot.headRevision,
    );
    assertExpectedBlobIdentity(identity, file.blobSha);
    return identity;
  }

  private async readPathIdentityAtRevision(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    path: string,
    revision: string,
  ): Promise<ImmutableTreeEntryIdentity> {
    const snapshot = await this.loadImmutableTree(octokit, settings, revision);
    const entry = snapshot.entries.get(path);
    if (!entry && snapshot.truncated) {
      return this.walkImmutableTreePath(octokit, settings, snapshot.rootTreeSha, path);
    }
    if (!entry) throw new Error("Changed path is missing from the immutable Git tree");
    return entry;
  }

  private async loadImmutableTree(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    revision: string,
  ): Promise<ImmutableTreeSnapshot> {
    const key = `${settings.owner}/${settings.name}@${revision}`;
    const cached = this.immutableTreeCache.get(key);
    if (cached) return cached;
    if (this.immutableTreeCache.size >= MAX_IMMUTABLE_TREE_CACHE_ENTRIES) {
      const oldestKey = this.immutableTreeCache.keys().next().value;
      if (oldestKey) this.immutableTreeCache.delete(oldestKey);
    }
    const loading = this.fetchImmutableTree(octokit, settings, revision);
    this.immutableTreeCache.set(key, loading);
    void loading.catch(() => {
      if (this.immutableTreeCache.get(key) === loading) this.immutableTreeCache.delete(key);
    });
    return loading;
  }

  private async fetchImmutableTree(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    revision: string,
  ): Promise<ImmutableTreeSnapshot> {
    const commit = await octokit.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", {
      owner: settings.owner,
      repo: settings.name,
      commit_sha: revision,
      headers: API_VERSION_HEADERS,
    });
    const tree = await octokit.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
      owner: settings.owner,
      repo: settings.name,
      tree_sha: commit.data.tree.sha,
      recursive: "1",
      headers: API_VERSION_HEADERS,
    });
    const entries = new Map<string, ImmutableTreeEntryIdentity>();
    for (const entry of tree.data.tree) {
      if (!entry.path || !entry.mode) continue;
      entries.set(entry.path, Object.freeze({
        mode: entry.mode,
        ...(entry.sha ? { sha: entry.sha } : {}),
        ...(entry.size !== undefined ? { size: entry.size } : {}),
      }));
    }
    return Object.freeze({
      rootTreeSha: commit.data.tree.sha,
      entries,
      truncated: Boolean(tree.data.truncated),
    });
  }

  private async walkImmutableTreePath(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    rootTreeSha: string,
    path: string,
  ): Promise<ImmutableTreeEntryIdentity> {
    const segments = path.split("/");
    if (
      segments.length === 0
      || segments.length > MAX_GIT_PATH_SEGMENTS
      || segments.some(segment => !segment || segment === "." || segment === "..")
    ) {
      throw new Error("Changed path is invalid for immutable Git tree traversal");
    }
    let treeSha = rootTreeSha;
    for (let index = 0; index < segments.length; index += 1) {
      const entries = await this.loadDirectTree(octokit, settings, treeSha);
      const entry = entries.find(candidate => candidate.path === segments[index]);
      if (!entry) throw new Error("Changed path is missing from the immutable Git tree");
      if (index === segments.length - 1) return entry;
      if (entry.type !== "tree" || !entry.sha) {
        throw new Error("Changed path crosses a non-directory Git tree entry");
      }
      treeSha = entry.sha;
    }
    throw new Error("Changed path is missing from the immutable Git tree");
  }

  private async loadDirectTree(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    treeSha: string,
  ): Promise<readonly ImmutableDirectTreeEntry[]> {
    const key = `${settings.owner}/${settings.name}@tree:${treeSha}`;
    const cached = this.directTreeCache.get(key);
    if (cached) return cached;
    if (this.directTreeCache.size >= MAX_DIRECT_TREE_CACHE_ENTRIES) {
      const oldestKey = this.directTreeCache.keys().next().value;
      if (oldestKey) this.directTreeCache.delete(oldestKey);
    }
    const loading = this.fetchDirectTree(octokit, settings, treeSha);
    this.directTreeCache.set(key, loading);
    void loading.catch(() => {
      if (this.directTreeCache.get(key) === loading) this.directTreeCache.delete(key);
    });
    return loading;
  }

  private async fetchDirectTree(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    treeSha: string,
  ): Promise<readonly ImmutableDirectTreeEntry[]> {
    const response = await octokit.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
      owner: settings.owner,
      repo: settings.name,
      tree_sha: treeSha,
      headers: API_VERSION_HEADERS,
    });
    if (response.data.truncated) throw new Error("Direct Git tree response was unexpectedly truncated");
    return Object.freeze(response.data.tree.flatMap(entry => {
      if (!entry.path || !entry.mode || !entry.type) return [];
      return [Object.freeze({
        path: entry.path,
        type: entry.type,
        mode: entry.mode,
        ...(entry.sha ? { sha: entry.sha } : {}),
        ...(entry.size !== undefined ? { size: entry.size } : {}),
      })];
    }));
  }

  private async readBlob(
    octokit: Octokit,
    owner: string,
    repo: string,
    sha: string,
  ): Promise<Buffer> {
    const response = await octokit.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
      owner,
      repo,
      file_sha: sha,
      headers: API_VERSION_HEADERS,
    });
    if (response.data.encoding !== "base64") {
      throw new Error("GitHub returned an unsupported Git blob encoding");
    }
    return Buffer.from(response.data.content.replace(/\s/g, ""), "base64");
  }

  private async findPublishedReview(
    octokit: Octokit,
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    marker: string,
    appSlug: string,
  ) {
    for (let page = 1; ; page += 1) {
      const response = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
        owner: settings.owner,
        repo: settings.name,
        pull_number: snapshot.pullRequestNumber,
        per_page: 100,
        page,
        headers: API_VERSION_HEADERS,
      });
      const found = response.data.find(review => (
        review.body?.includes(marker)
        && review.user?.login.toLocaleLowerCase("en-US") === `${appSlug}[bot]`.toLocaleLowerCase("en-US")
      ));
      if (found) return found;
      if (response.data.length < 100) return undefined;
    }
  }
}

function hasBinaryContent(bytes: Buffer): boolean {
  if (bytes.length === 0) return false;
  const sample = bytes.subarray(0, Math.min(bytes.length, 8_192));
  return sample.includes(0);
}

function resolveTreeExclusion(
  identity: ImmutableTreeEntryIdentity | undefined,
): "symlink" | "submodule" | undefined {
  if (identity?.mode === "120000") return "symlink";
  if (identity?.mode === "160000") return "submodule";
  return undefined;
}

function isMissingImmutableTreePath(error: unknown): boolean {
  return error instanceof Error
    && error.message === "Changed path is missing from the immutable Git tree";
}

function requireBlobSize(identity: ImmutableTreeEntryIdentity | undefined): number {
  if (!identity) return 0;
  if (!Number.isSafeInteger(identity.size) || identity.size! < 0) {
    throw new Error("GitHub tree entry is missing a valid blob size");
  }
  return identity.size!;
}

function assertExpectedBlobIdentity(identity: ImmutableTreeEntryIdentity, expectedSha: string): void {
  if (!/^[a-f0-9]{40}$/i.test(expectedSha) || identity.sha !== expectedSha) {
    throw new Error("Head source does not match the changed-file blob");
  }
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "status" in error && error.status === 404);
}

function parseNumericId(value: string, label: string): number {
  if (!/^\d+$/.test(value)) throw new TypeError(`Invalid GitHub ${label} ID`);
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new TypeError(`Invalid GitHub ${label} ID`);
  return id;
}

export function renderFinding(finding: ProposedCodeReviewFinding): string {
  const explanation = `**[${finding.severity.toUpperCase()}] ${finding.title}**\n\n${finding.explanation}`;
  if (!finding.suggestion) return explanation;
  const fence = suggestionFence(finding.suggestion.replacement);
  return `${explanation}\n\n${fence}suggestion\n${finding.suggestion.replacement}\n${fence}`;
}

export function renderCodeReviewSummary(
  report: CodeReviewReport,
  findings: readonly ProposedCodeReviewFinding[],
  files: readonly import("../../domain/ports/CodeReviewRepository.js").PersistedCodeReviewFile[],
  coverage: CodeReviewPublicationCoverage,
  marker: string,
  maximumCharacters = 60_000,
  maximumInlineComments = 50,
): string {
  const changes = report.changes.map(change => `- ${change}`).join("\n");
  const publishedInlineFindings = new Set(
    findings.filter(finding => finding.location.kind === "inline").slice(0, maximumInlineComments),
  );
  const findingEntries = findings.map((finding, index) => {
    const location = finding.location.path
      ? ` (${finding.location.path}${finding.location.line ? `:${finding.location.line}` : ""})`
      : "";
    const heading = `${index + 1}. **${finding.severity.toUpperCase()}** ${finding.title}${location}`;
    return Object.freeze({
      finding,
      line: publishedInlineFindings.has(finding)
        ? heading
        : `${heading}\n\n   ${finding.explanation}`,
    });
  });
  const noFindings = "GAIA found no actionable issues in the eligible changed source.";
  let includedFindingEntries = [...findingEntries];
  let omittedFindingCount = 0;
  const renderBaseline = () => {
    const publicationCounts = resolveDisplayedPublicationFindingCounts(
      findings,
      includedFindingEntries.map(entry => entry.finding),
      maximumInlineComments,
    );
    const publicationOutcome = `GAIA published ${publicationCounts.inline} inline review comments and retained ${publicationCounts.summaryOnly} additional findings in this summary.`;
    return [
      marker,
      "## Pull request overview",
      report.overview,
      publicationOutcome,
      "### Changes",
      changes,
      "## Findings",
      ...(findings.length === 0 ? [noFindings] : includedFindingEntries.map(entry => entry.line)),
      ...(omittedFindingCount > 0 ? [
        `${omittedFindingCount} additional finding(s) omitted from this summary; validated findings remain in GAIA.`,
      ] : []),
      "## Reviewed changes",
      renderCoverage(coverage, publicationCounts),
    ].join("\n\n");
  };
  let baseline = renderBaseline();
  while (baseline.length > maximumCharacters
    && findings.length > 0
    && includedFindingEntries.length > 0) {
    includedFindingEntries.pop();
    omittedFindingCount += 1;
    baseline = renderBaseline();
  }
  if (baseline.length > maximumCharacters) {
    throw new Error("Code-review report cannot fit the configured GitHub body limit");
  }

  const reviewedFiles = files.filter(file => file.eligible && file.reviewedAt && file.summary);
  const rows = reviewedFiles.map(file =>
    `| ${escapeTableCell(file.path)} | ${escapeTableCell(file.summary!)} |`);
  if (rows.length === 0) return baseline;
  const allRowsOmitted = `${rows.length} reviewed file description(s) omitted from this GitHub view.`;
  while (`${baseline}\n\n${allRowsOmitted}`.length > maximumCharacters
    && findings.length > 0
    && includedFindingEntries.length > 0) {
    includedFindingEntries.pop();
    omittedFindingCount += 1;
    baseline = renderBaseline();
  }
  if (`${baseline}\n\n${allRowsOmitted}`.length > maximumCharacters) {
    throw new Error("Code-review report cannot fit reviewed-file disclosure within the GitHub body limit");
  }
  const tableHeader = "| File | Description |\n| --- | --- |";
  const collapsed = rows.length > 20;
  const prefix = collapsed ? "<details>\n<summary>Reviewed files</summary>\n\n" : "";
  const suffix = collapsed ? "\n\n</details>" : "";
  let includedRows: string[] = [];
  for (const row of rows) {
    const candidateRows = [...includedRows, row];
    const omitted = rows.length - candidateRows.length;
    const disclosure = omitted > 0
      ? `\n\n${omitted} reviewed file description(s) omitted from this GitHub view.`
      : "";
    const table = `${prefix}${tableHeader}\n${candidateRows.join("\n")}${disclosure}${suffix}`;
    if (`${baseline}\n\n${table}`.length > maximumCharacters) break;
    includedRows = candidateRows;
  }
  if (includedRows.length === 0) return `${baseline}\n\n${allRowsOmitted}`;
  const omittedRows = rows.length - includedRows.length;
  const disclosure = omittedRows > 0
    ? `\n\n${omittedRows} reviewed file description(s) omitted from this GitHub view.`
    : "";
  const table = `${prefix}${tableHeader}\n${includedRows.join("\n")}${disclosure}${suffix}`;
  return `${baseline}\n\n${table}`;
}

function renderCoverage(
  coverage: CodeReviewPublicationCoverage,
  publicationCounts: { readonly inline: number; readonly summaryOnly: number },
): string {
  const excluded = Object.entries(coverage.excludedFileCounts)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([reason, count]) => `${reason}: ${count}`)
    .join(", ");
  return [
    `GAIA reviewed ${coverage.reviewedFileCount} of ${coverage.eligibleFileCount} eligible file(s) across ${coverage.changedFileCount} changed file(s).`,
    excluded ? `Policy exclusions: ${excluded}.` : "No files were excluded by source policy.",
    `${publicationCounts.inline} finding(s) were published inline; ${publicationCounts.summaryOnly} additional finding(s) appear only in this summary.`,
  ].join(" ");
}

function resolveDisplayedPublicationFindingCounts(
  findings: readonly ProposedCodeReviewFinding[],
  displayedFindings: readonly ProposedCodeReviewFinding[],
  maximumInlineComments: number,
): { inline: number; summaryOnly: number } {
  const publishedInlineFindings = new Set(
    findings.filter(finding => finding.location.kind === "inline").slice(0, maximumInlineComments),
  );
  const summaryOnly = displayedFindings.filter(finding => !publishedInlineFindings.has(finding)).length;
  return { inline: publishedInlineFindings.size, summaryOnly };
}

function escapeTableCell(value: string): string {
  return value.replaceAll("|", String.raw`\|`).replaceAll(/\r?\n/g, " ").trim();
}

function resolveCheckConclusion(
  hasBlocking: boolean,
  findingCount: number,
): "failure" | "neutral" | "success" {
  if (hasBlocking) return "failure";
  return findingCount > 0 ? "neutral" : "success";
}

function suggestionFence(replacement: string): string {
  const longest = Math.max(0, ...[...replacement.matchAll(/`+/g)].map(match => match[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

export function hashCodeReviewSource(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}
