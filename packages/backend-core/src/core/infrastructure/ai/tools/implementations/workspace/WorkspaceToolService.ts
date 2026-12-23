import { WorkspaceGuiControlNotAdmittedError } from '../../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import type { RoutedWorkspaceExpectation } from '../../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceRun } from '../../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { randomBytes } from 'node:crypto';
import { workspaceCommandId } from '../../../../../../shared/utils/workspaceCommandIdentity.js';
import { RunRecoveryRequiredError } from '../../../../../domain/errors/RunRecoveryRequiredError.js';
import { inject, injectable } from "inversify";
import { WorkspaceRunAppService } from "../../../../../../shared/application/services/workspaces/WorkspaceRunAppService.js";
import { WorkspaceCapacityFullError } from '../../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';
import CoreTypes from "../../../../di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { SharedTypes } from "../../../../../../shared/di/types.js";
import { LoggerService } from "../../../../../../main.js";
import { WorkspaceRunnerInvocationRouter } from "../../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js";
import { parseWorkspaceRunnerProvider } from "../../../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { waitForRoutedSocket } from '../../../../../../shared/runtime/waitForRoutedSocket.js';
import { recoverWorkspaceCommandResponse } from '../../../../../../shared/runtime/workspaces/readWorkspaceCommandJournal.js';
import { isCompletedWorkspaceShellResponse, isWorkspaceShellCommandResult, workspaceCommandOutput } from '../../../../../../shared/utils/workspaceCommandResult.js';

@injectable()
export class WorkspaceToolService {
  constructor(
    @inject(SharedTypes.WorkspaceRunAppService) private readonly workspaceRunAppService: WorkspaceRunAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(SharedTypes.WorkspaceRunnerInvocationRouter) private readonly invocationRouter: WorkspaceRunnerInvocationRouter,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService
  ) { }

  async startRun(_: any, userId: string, conversationId?: string, context?: ToolExecutionContext) {
    if (!context?.runId) throw new Error('Workspace execution requires an active AI Run');
    const runnerImage = this.configService.getOptionalString('workspace-executor.image') ?? "gaia-workspace-executor:latest";
    const runnerProvider = parseWorkspaceRunnerProvider(
      this.configService.getOptionalString('workspace-executor.provider') ?? "docker",
    );
    const { run } = await this.workspaceRunAppService.startRun({
      userId,
      parentRunId: context.runId,
      conversationId,
      runnerImage: runnerImage,
      runnerProvider: runnerProvider,
      abortSignal: context.abortSignal,
      durable: context.execution?.durable,
      requiresGui: false,
    }).catch((error: unknown) => {
      if (error instanceof WorkspaceCapacityFullError) {
        throw new ToolExecutionFailure('computer_capacity_full', false, 'not_executed',
          error.holdsWorkspace ? error.message : 'The Computer is full. Start a new workspace after capacity is released.', { cause: error });
      }
      throw error;
    });

    this.loggerService.info(`Started workspace run with ID ${run.id} for user ${userId} using runner image ${runnerImage} on provider ${runnerProvider}`);

    return {
      runId: run.id,
      status: run.status,
      runnerProvider: run.runnerProvider,
      runnerImage: run.runnerImage,
      createdAt: run.createdAt,
      filesystemCapabilities: run.metadata?.filesystemCapabilities,
    };
  }

  async finishRun(runId: string, userId: string, context?: ToolExecutionContext, error?: string) {
    const run = await this.requireAuthority(runId, userId, context);
    await this.workspaceRunAppService.finishRun(runId, error, context?.abortSignal);
    this.loggerService.info(`Finished workspace run with ID ${runId} with status ${error ? "failed" : "completed"}`);
    if (run.durable) return { runId, status: 'retained', message: 'Workspace compute stopped; files are retained.' };
    return { runId, status: error ? "failed" : "completed", message: error ? `Run finished with error: ${error}` : "Workspace run finished successfully" };
  }

  async getRunStatus(runId: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);

    return {
      runId: run.id,
      status: run.status,
      runnerProvider: run.runnerProvider,
      runnerImage: run.runnerImage,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      lastError: run.lastError,
      outputs: run.outputs,
      filesystemCapabilities: run.metadata?.filesystemCapabilities,
    };
  }

  async exec(runId: string, command: string, userId: string, context?: ToolExecutionContext, cwd?: string, async = false) {
    const run = await this.requireAuthority(runId, userId, context);
    if (async && !run.durable) throw new Error("Asynchronous commands require a durable workspace");
    const payload = { command, cwd, ...(async ? { async: true } : {}) };

    this.loggerService.info(`workspace_exec: runId=${runId}, command="${command.split(' ')[0]}", cwd="${cwd || ''}"`);
    return this.invoke(runId, "exec", payload, 30000, context, guiExpectation(run));
  }

  async commandStatus(runId: string, commandId: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, 'exec_status', { commandId }, 30_000, context, guiExpectation(run));
  }

  async commandOutput(runId: string, commandId: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, 'exec_output', { commandId }, 30_000, context, guiExpectation(run));
  }

  async cancelCommand(runId: string, commandId: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, 'exec_cancel', { commandId }, 30_000, context, guiExpectation(run));
  }

  async writeFile(runId: string, path: string, content: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, "write_file", { filePath: path, content }, 30000, context, guiExpectation(run));
  }

  async readFile(runId: string, path: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, "read_file", { filePath: path }, 30000, context, guiExpectation(run));
  }

  async listFiles(runId: string, path: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, "list_files", { dirPath: path }, 30000, context, guiExpectation(run));
  }

  async getDirectoryTree(runId: string, path: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, "tree", { dirPath: path }, 30000, context, guiExpectation(run));
  }

  async changeDirectory(runId: string, path: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, "cd", { dirPath: path }, 30000, context, guiExpectation(run));
  }

  async deleteFile(runId: string, path: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, "delete_file", { filePath: path }, 30000, context, guiExpectation(run));
  }

  async moveFile(runId: string, sourcePath: string, destinationPath: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, "move_file", { sourcePath, destinationPath }, 30000, context, guiExpectation(run));
  }

  async listActiveRuns(userId: string) {
    const runs = await this.workspaceRunAppService.listActiveRuns(userId);
    return runs.map(run => ({
      runId: run.id,
      status: run.status,
      runnerProvider: run.runnerProvider,
      runnerImage: run.runnerImage,
      createdAt: run.createdAt,
    }));
  }

  async gitClone(runId: string, repoUrl: string, userId: string, context?: ToolExecutionContext, branch?: string, directory?: string, cwd?: string) {
    const run = await this.requireAuthority(runId, userId, context);
    const payload: { repoUrl: string; branch?: string; directory?: string } = { repoUrl };
    if (branch) payload.branch = branch;
    const destination = directory || cwd;
    if (destination) payload.directory = destination;

    this.loggerService.info(`workspace_git_clone: runId=${runId}`);

    return this.invoke(runId, "git_clone", payload, 60000, context, guiExpectation(run));
  }

  async gitFetch(runId: string, repoUrl: string, userId: string, context?: ToolExecutionContext, branch?: string, cwd?: string) {
    const run = await this.requireAuthority(runId, userId, context);
    const payload: { repoUrl: string; branch?: string; cwd?: string } = { repoUrl };
    if (branch !== undefined) payload.branch = branch;
    if (cwd !== undefined) payload.cwd = cwd;
    this.loggerService.info(`workspace_git_fetch: runId=${runId}`);
    return this.invoke(runId, "git_fetch", payload, 60000, context, guiExpectation(run));
  }

  async gitPush(runId: string, repoUrl: string, userId: string, context?: ToolExecutionContext, branch?: string, cwd?: string) {
    const run = await this.requireAuthority(runId, userId, context);
    const payload: any = { repoUrl };
    if (branch) payload.branch = branch;
    if (cwd) payload.cwd = cwd;

    this.loggerService.info(`workspace_git_push: runId=${runId}`);

    return this.invoke(runId, "git_push", payload, 60000, context, guiExpectation(run));
  }

  async gitConfig(runId: string, key: string, value: string, userId: string, context?: ToolExecutionContext, cwd?: string) {
    const run = await this.requireAuthority(runId, userId, context);
    const payload: any = { key, value };
    if (cwd) payload.cwd = cwd;

    this.loggerService.info(`workspace_git_config: runId=${runId}`);

    return this.invoke(runId, "git_config", payload, 30000, context, guiExpectation(run));
  }

  async getOperatingSystem(runId: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.requireAuthority(runId, userId, context);
    return this.invoke(runId, "get_operating_system", {}, 30000, context, guiExpectation(run));
  }

  async gitCommit(
    runId: string,
    repoUrl: string,
    message: string,
    userId: string,
    context?: ToolExecutionContext,
    cwd?: string,
  ) {
    const run = await this.requireAuthority(runId, userId, context);
    const payload: Record<string, string> = { repoUrl, message };
    if (cwd) payload.cwd = cwd;

    this.loggerService.info(`workspace_git_commit: runId=${runId}`);

    return this.invoke(runId, "git_commit", payload, 30000, context, guiExpectation(run));
  }

  async publishArtifacts(
    runId: string,
    artifacts: Array<{ path: string; displayName?: string }>,
    userId: string,
    context?: ToolExecutionContext,
  ) {
    const run = await this.requireAuthority(runId, userId, context);
    const result = await this.invoke<{ artifacts?: Array<Record<string, unknown>> }>(
      runId,
      'publish_artifacts',
      { artifacts },
      this.artifactUploadTimeoutMs(),
      context,
      guiExpectation(run),
    );
    return {
      artifacts: (result.artifacts ?? []).map(artifact => ({ type: 'file', ...artifact })),
    };
  }

  private async invoke<T = unknown>(
    runId: string,
    action: string,
    payload: unknown,
    timeoutMs: number,
    context?: ToolExecutionContext,
    workspaceExpectation?: RoutedWorkspaceExpectation,
  ): Promise<T> {
    const idempotencyKey = invocationIdempotencyKey(context, action);
    // Git permits bind to a journal ID even for a single-use, non-replayable invocation.
    const commandId = idempotencyKey ?? (action.startsWith('git_') ? randomBytes(32).toString('hex') : undefined);
    if (idempotencyKey) {
      const started = Date.now();
      await waitForRoutedSocket(this.invocationRouter, runId, timeoutMs, context?.abortSignal);
      timeoutMs = Math.max(1, timeoutMs - (Date.now() - started));
    }

    try {
      const result = await this.invocationRouter.invoke<T>({
        targetId: runId, action, payload, timeoutMs,
        abortSignal: context?.abortSignal, idempotencyKey: commandId,
        ...(idempotencyKey ? { replayOnReconnect: true } : {}),
        ...(workspaceExpectation ? { workspaceExpectation, workspaceGuiFreshClaim: context?.workspaceGuiFreshClaim } : {}),
      });
      return invocationResult(action, payload, result);
    } catch (error) {
      if (workspaceExpectation && error instanceof WorkspaceGuiControlNotAdmittedError) {
        throw new ToolExecutionFailure('workspace_gui_control_held', false, 'not_executed',
          'Workspace command was refused before execution because GUI control belongs to the human controller.');
      }
      if (commandId && isInvocationAborted(context)) {
        await this.invocationRouter.invoke({
          targetId: runId, action: 'exec_cancel', payload: { commandId }, timeoutMs: 3_000,
        }).catch(() => undefined);
        throw error;
      }
      if (!idempotencyKey) throw error;
      return this.recoverCommand<T>(runId, idempotencyKey, action, payload, error, context?.abortSignal, workspaceExpectation);
    }
  }

  private async recoverCommand<T>(
    runId: string, commandId: string, action: string, payload: unknown, originalError: unknown, signal?: AbortSignal,
    workspaceExpectation?: RoutedWorkspaceExpectation,
  ): Promise<T> {
    const response = await recoverWorkspaceCommandResponse(this.invocationRouter, runId, commandId, action, payload, signal, workspaceExpectation);
    if (!response) throw new RunRecoveryRequiredError('workspace_command_unresolved', { cause: originalError });
    if (!response.success && !isCompletedWorkspaceShellResponse(response)) {
      // The matching completed journal authenticates id/action/requestHash above.
      // Only this closed supervisor response proves that remote Git effects never began.
      if ((action === 'git_fetch' || action === 'git_push') && response.success === false
        && response.error === 'Isolated remote Git refused before effects'
        && Object.keys(response).length === 4
        && ['id', 'action', 'success', 'error'].every(field => Object.hasOwn(response, field))) {
        throw new ToolExecutionFailure('managed_git_remote_refused', false, 'not_executed',
          'Managed Git remote operation was refused before effects.');
      }
      throw new Error('Workspace command failed');
    }
    return workspaceCommandOutput(payload, response) as T;
  }

  private async requireAuthority(runId: string, userId: string, context?: ToolExecutionContext) {
    const run = await this.workspaceRunAppService.requireActiveRun(runId, userId, context?.runId);
    if (context?.execution?.durable && !run.durable) throw new Error('Durable execution requires a journal-backed workspace');
    return run;
  }

  private artifactUploadTimeoutMs(): number {
    return this.configService.getOptionalNumber('workspace-executor.artifacts.uploadTimeoutMs') ?? 120_000;
  }
}

function invocationIdempotencyKey(context: ToolExecutionContext | undefined, action: string): string | undefined {
  return context?.execution?.durable && context.runId && context.invocation
    ? workspaceCommandId(context.runId, context.invocation.providerToolCallId, action)
    : undefined;
}

function invocationResult<T>(action: string, payload: unknown, result: T): T {
  return isWorkspaceShellCommandResult(result) && result.response.action === action
    ? workspaceCommandOutput(payload, result.response) as T
    : result;
}

function isInvocationAborted(context: ToolExecutionContext | undefined): boolean | undefined {
  return context?.abortSignal?.aborted;
}

function guiExpectation(run: WorkspaceRun): RoutedWorkspaceExpectation | undefined {
  if (run.gui !== true || typeof run.parentRunId !== 'string' || typeof run.generation !== 'number'
    || !Number.isSafeInteger(run.generation) || run.generation < 1) return;
  return { workspaceId: run.id, userId: run.userId, parentRunId: run.parentRunId, generation: run.generation };
}
