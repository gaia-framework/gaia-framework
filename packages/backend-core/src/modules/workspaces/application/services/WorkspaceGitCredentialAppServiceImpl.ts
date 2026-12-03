import { inject, injectable, optional } from "inversify";
import type { WorkspaceRunnerInvocationRouter } from "../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js";
import { workspaceCommandHash } from "../../../../shared/utils/workspaceCommandIdentity.js";
import type { WorkspaceRunAppService } from "../../../../shared/application/services/workspaces/WorkspaceRunAppService.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { GitHubInteractiveCredentialProvider } from "../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import { GitHubInteractiveCredentialError } from "../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import {
  InvalidGitHubRepositoryUrlError,
  normalizeGitHubRepositoryUrl,
} from "../../domain/models/GitHubRepositoryUrl.js";
import {
  type IsolatedCloneApproval, type IsolatedCloneIntent, type IsolatedRemoteApproval,
  type IssueWorkspaceGitCredentialInput, type WorkspaceGitCredential,
  type WorkspaceGitCredentialAppService, WorkspaceGitCredentialError,
} from './WorkspaceGitCredentialAppService.js';

function invalidClone() { return new WorkspaceGitCredentialError(400, 'invalid_clone_request', 'Invalid isolated clone request'); }

function deniedClone() { return new WorkspaceGitCredentialError(403, 'clone_unavailable', 'Original isolated clone authority is unavailable'); }

@injectable()
export class WorkspaceGitCredentialAppServiceImpl implements WorkspaceGitCredentialAppService {
  constructor(
    @inject(SharedTypes.WorkspaceRunAppService)
    private readonly workspaceRuns: WorkspaceRunAppService,
    @inject(SharedTypes.GitHubInteractiveCredentialProvider)
    private readonly githubCredentials: GitHubInteractiveCredentialProvider,
    @inject(SharedTypes.WorkspaceRunnerInvocationRouter) @optional() private readonly runner?: WorkspaceRunnerInvocationRouter,
  ) {}

  async issueCredential(input: IssueWorkspaceGitCredentialInput): Promise<WorkspaceGitCredential> {
    const runToken = input.runToken;
    const run = await this.verifyRun(runToken);
    if (run.id !== input.runId) {
      throw new WorkspaceGitCredentialError(
        403,
        "workspace_run_mismatch",
        "Run ID does not match the authenticated workspace Run",
      );
    }

    // Isolated supervisors use the command-bound routes for every authenticated Git transfer.
    if (run.durable && run.computerId && this.workspaceRuns.usesIsolatedGit?.(run) !== false) throw deniedClone();
    const repository = this.validateRepository(input.repoUrl);
    const perform = async () => {
      let credential: WorkspaceGitCredential;
      try {
        credential = await this.githubCredentials.resolve({
          userId: run.userId,
          repository,
          operation: input.purpose === "push" ? "write" : "read",
        });
      } catch (error) {
        if (error instanceof GitHubInteractiveCredentialError && error.code !== "credential_unavailable") {
          throw new WorkspaceGitCredentialError(
            403,
            `github_${error.code}`,
            error.message,
            { cause: error },
          );
        }
        throw this.internalError(error);
      }
      // Resolution can outlive a stop, expiry or replacement; authenticate the same token before publication.
      const current = await this.verifyRun(runToken);
      if (current.durable && current.computerId && this.workspaceRuns.usesIsolatedGit?.(current) !== false) throw deniedClone();
      return Object.freeze({ token: credential.token, expiresAt: credential.expiresAt });
    };
    if (!run.gui || !run.durable || !run.computerId) return perform();
    if (!this.workspaceRuns.withPrivateGuiActivity) throw new Error('Workspace activity authority is unavailable');
    return this.workspaceRuns.withPrivateGuiActivity(run, 'github_credential', perform);
  }

  async authorizeIsolatedClone(runToken: string, input: unknown): Promise<IsolatedCloneApproval> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidClone();
    const row = input as Record<string, unknown>;
    if (Object.keys(row).some(key => !['runId', 'commandId', 'phase', 'intent', 'parentRunId', 'generation'].includes(key))
      || typeof row.runId !== 'string' || typeof row.commandId !== 'string' || !/^[a-f0-9]{64}$/.test(row.commandId)
      || (row.phase !== 'acquire' && row.phase !== 'deliver') || !row.intent || typeof row.intent !== 'object' || Array.isArray(row.intent)) throw invalidClone();
    const { runId, commandId, phase } = row;
    const intent = row.intent as Record<string, unknown>;
    if (Object.keys(intent).some(key => !['repoUrl', 'branch', 'directory'].includes(key)) || typeof intent.repoUrl !== 'string'
      || [intent.branch, intent.directory].some(value => value !== undefined && (typeof value !== 'string' || !value || value.length > 255))) throw invalidClone();
    if (phase === 'acquire' && ('parentRunId' in row || 'generation' in row)
      || phase === 'deliver' && (typeof row.parentRunId !== 'string' || typeof row.generation !== 'number')) throw invalidClone();
    const repo = this.validateRepository(intent.repoUrl), repoUrl = 'https://github.com/' + repo.owner + '/' + repo.name + '.git';
    const requestHash = workspaceCommandHash('git_clone', intent as unknown as IsolatedCloneIntent);
    const verify = async () => {
      if (!this.workspaceRuns.verifyIsolatedGitRunnerCredential || !this.runner) throw deniedClone();
      const { run, expiresAt } = await this.workspaceRuns.verifyIsolatedGitRunnerCredential(runToken);
      if (!this.workspaceRuns.usesIsolatedGit?.(run) || run.id !== runId || !run.computerId || !run.parentRunId || !run.generation || !run.durable
        || (phase === 'deliver' && (run.parentRunId !== row.parentRunId || run.generation !== row.generation))) throw deniedClone();
      const binding = { workspaceId: run.id, parentRunId: run.parentRunId, generation: run.generation, userId: run.userId };
      const original = await this.runner.invoke<{ commandId: string; status: string; requestHash?: string }>({
        targetId: runId, action: 'command_status', payload: { commandId, requestHash }, timeoutMs: 3000, workspaceExpectation: binding
      });
      if (original?.status !== 'running' || original.commandId !== commandId || original.requestHash !== requestHash) throw deniedClone();
      return { run, binding, expiresAt };
    };
    const before = await verify();
    if (!this.workspaceRuns.withPrivateGuiActivity) throw deniedClone();

    return this.workspaceRuns.withPrivateGuiActivity(before.run, 'github_credential', async () => {
      const credential = await this.githubCredentials.resolve({ userId: before.run.userId, repository: repo, operation: 'read' });
      const after = await verify();
      if (after.binding.parentRunId !== before.binding.parentRunId || after.binding.generation !== before.binding.generation ||
        after.run.computerId !== before.run.computerId || after.run.userId !== before.run.userId ||
        after.run.placement?.profileId !== before.run.placement?.profileId ||
        after.run.placement?.profileRevision !== before.run.placement?.profileRevision) throw deniedClone();
      const end = Math.min(Date.parse(before.expiresAt), Date.parse(after.expiresAt), credential.expiresAt?.getTime() ?? Infinity);
      if (!Number.isFinite(end) || end <= Date.now() || !credential.token) throw deniedClone();
      return { runId, parentRunId: after.binding.parentRunId, generation: after.binding.generation, commandId, requestHash, repoUrl,
        expiresAt: new Date(end).toISOString(), ...(phase === 'acquire' ? { token: credential.token } : {}) };
    });
  }

  async authorizeIsolatedRemote(runToken: string, input: unknown): Promise<IsolatedRemoteApproval> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidClone();
    const row = input as Record<string, unknown>;
    if (Object.keys(row).some(key => !['runId','commandId','action','phase','intent','parentRunId','generation'].includes(key))
      || typeof row.runId !== 'string' || typeof row.commandId !== 'string' || !/^[a-f0-9]{64}$/.test(row.commandId)
      || (row.action !== 'git_fetch' && row.action !== 'git_push') || !['read','write','deliver'].includes(String(row.phase))
      || row.action === 'git_fetch' && row.phase === 'write'
      || !row.intent || typeof row.intent !== 'object' || Array.isArray(row.intent)) throw invalidClone();
    const { runId, commandId, action } = row, phase = row.phase as IsolatedRemoteApproval['phase'];
    const intent = row.intent as Record<string, unknown>;
    if (Object.keys(intent).some(key => !['repoUrl','branch','cwd'].includes(key)) || typeof intent.repoUrl !== 'string'
      // eslint-disable-next-line no-control-regex -- Reject control bytes and whitespace in untrusted repository URLs.
      || intent.repoUrl.length > 2048 || /[\x00-\x20\x7f]/.test(intent.repoUrl)
      || intent.branch !== undefined && (typeof intent.branch !== 'string' || !intent.branch || intent.branch.length > 255)
      // eslint-disable-next-line no-control-regex -- Reject control bytes in untrusted working-directory paths.
      || intent.cwd !== undefined && (typeof intent.cwd !== 'string' || !intent.cwd || intent.cwd.length > 4096 || /[\x00-\x1f\x7f]/.test(intent.cwd))) throw invalidClone();
    if ((row.parentRunId === undefined) !== (row.generation === undefined)
      || row.parentRunId !== undefined && (typeof row.parentRunId !== 'string' || !Number.isSafeInteger(row.generation) || Number(row.generation) < 1)
      || phase !== 'read' && row.parentRunId === undefined) throw invalidClone();
    const repository = this.validateRepository(intent.repoUrl), repoUrl = `https://github.com/${repository.owner}/${repository.name}.git`;
    const requestHash = workspaceCommandHash(action, intent);
    const verify = async () => {
      if (!this.workspaceRuns.verifyIsolatedGitRunnerCredential || !this.runner) throw deniedClone();
      const { run, expiresAt } = await this.workspaceRuns.verifyIsolatedGitRunnerCredential(runToken);
      if (!this.workspaceRuns.usesIsolatedGit?.(run) || run.id !== runId || !run.durable || !run.computerId
        || !run.parentRunId || !run.generation || row.parentRunId !== undefined && (row.parentRunId !== run.parentRunId || row.generation !== run.generation)) throw deniedClone();
      const binding = { workspaceId:run.id,parentRunId:run.parentRunId,generation:run.generation,userId:run.userId };
      const original = await this.runner.invoke<{commandId:string;status:string;requestHash?:string}>({
        targetId:runId,action:'command_status',payload:{commandId,requestHash},timeoutMs:3000,workspaceExpectation:binding });
      if (original?.status !== 'running' || original.commandId !== commandId || original.requestHash !== requestHash) throw deniedClone();
      return {run,binding,expiresAt};
    };
    const before = await verify();
    if (!this.workspaceRuns.withPrivateGuiActivity) throw deniedClone();

    return this.workspaceRuns.withPrivateGuiActivity(before.run,'github_credential',async()=>{
      const credential = await this.githubCredentials.resolve({userId:before.run.userId,repository,operation:phase === 'write' ? 'write':'read'});
      const after = await verify();
      if (after.binding.parentRunId !== before.binding.parentRunId || after.binding.generation !== before.binding.generation
        || after.run.userId !== before.run.userId || after.run.computerId !== before.run.computerId
        || after.run.placement?.profileId !== before.run.placement?.profileId || after.run.placement?.profileRevision !== before.run.placement?.profileRevision) throw deniedClone();
      const expires = Math.min(Date.parse(before.expiresAt),Date.parse(after.expiresAt),credential.expiresAt?.getTime() ?? Infinity);
      if (!Number.isFinite(expires) || expires <= Date.now() || !credential.token) throw deniedClone();
      return {runId,parentRunId:after.binding.parentRunId,generation:after.binding.generation,commandId,requestHash,
        action,phase,repoUrl,expiresAt:new Date(expires).toISOString(),...(phase === 'deliver' ? {}:{token:credential.token})};
    });
  }

  private async verifyRun(runToken: string) {
    try {
      return await this.workspaceRuns.verifyRunTokenAndGetRun(runToken);
    } catch (error) {
      throw new WorkspaceGitCredentialError(
        401,
        "workspace_run_unauthorized",
        "Workspace Run authentication failed",
        { cause: error },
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
        throw new WorkspaceGitCredentialError(
          400,
          "invalid_github_repository",
          error.message,
          { cause: error },
        );
      }
      throw error;
    }
  }

  private internalError(cause: unknown): WorkspaceGitCredentialError {
    return new WorkspaceGitCredentialError(
      500,
      "github_credential_unavailable",
      "A GitHub credential could not be issued",
      { cause: cause instanceof Error ? cause : undefined },
    );
  }
}
