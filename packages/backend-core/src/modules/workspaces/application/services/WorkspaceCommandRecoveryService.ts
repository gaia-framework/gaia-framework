import { workspaceToolCommand, type WorkspaceToolCommand as WorkspaceCommand } from '../../../../shared/utils/workspaceToolCommand.js';
import { inject, injectable, optional } from 'inversify';
import type { WorkspaceGuiAppService } from '../../../../shared/application/services/workspaces/desktop/WorkspaceGuiAppService.js';
import { isWorkspaceGuiAction, type WorkspaceGuiAction } from '../../../../shared/domain/models/workspaces/WorkspaceGuiAction.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { WorkspaceRunnerInvocationRouter } from '../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../shared/utils/workspaceCommandIdentity.js';
import type { WorkspaceRunRepository } from '../../domain/ports/repositories/WorkspaceRunRepository.js';
import { WorkspaceTypes } from '../../infrastructure/di/types.js';
import { isCompletedWorkspaceShellResponse, managedGitRefusalMessage, workspaceCommandOutput } from '../../../../shared/utils/workspaceCommandResult.js';
import { readWorkspaceCommandJournal, type WorkspaceCommandJournalState } from '../../../../shared/runtime/workspaces/readWorkspaceCommandJournal.js';

type RecoveryInput = Parameters<NonNullable<WorkspaceRunAppService['reconcileToolInvocation']>>[0];
type RecoveryResult = Awaited<ReturnType<NonNullable<WorkspaceRunAppService['reconcileToolInvocation']>>>;

type CommandState = WorkspaceCommandJournalState;
type RecoveryRun = Awaited<ReturnType<WorkspaceRunRepository['findById']>>;

@injectable()
export class WorkspaceCommandRecoveryService {
  constructor(
    @inject(WorkspaceTypes.WorkspaceRunRepository) private readonly runs: Pick<WorkspaceRunRepository, 'findById'>,
    @inject(SharedTypes.WorkspaceRunnerInvocationRouter) private readonly router: WorkspaceRunnerInvocationRouter,
    @inject(SharedTypes.WorkspaceGuiAppServiceFactory) @optional() private readonly gui?: () => WorkspaceGuiAppService,
  ) {}

  async reconcile(input: RecoveryInput): Promise<RecoveryResult> {
    let args: unknown;
    try { args = JSON.parse(input.argumentsJson); } catch { return { status: 'unknown' }; }
    if (!isObject(args) || typeof args.runId !== 'string') return { status: 'unknown' };

    const run = await this.runs.findById(args.runId);
    if (!canRecoverRun(run, input)) {
      return { status: 'unknown' };
    }
    const command = workspaceToolCommand(input.toolName, args);
    if (!command) return { status: 'unknown' };
    const commandId = workspaceCommandId(input.parentRunId, input.providerToolCallId, command.action);
    const requestHash = workspaceCommandHash(command.action, command.payload);
    if (isWorkspaceGuiAction(command.action)) return this.recoverGui(run, input,
      { action: command.action, payload: command.payload }, commandId, requestHash);
    const state = await readWorkspaceCommandJournal(this.router, run.id, commandId, requestHash, input.abortSignal);

    const recorded = recordedResult(input.toolName, command, commandId, requestHash, state);
    if (recorded) return recorded;
    if (!canRepeatRead(command, requestHash, state)) return { status: 'unknown' };

    return this.repeatRead(run.id, command, input.toolName);
  }

  private async recoverGui(run: NonNullable<RecoveryRun>, input: RecoveryInput,
    command: WorkspaceCommand & { action: WorkspaceGuiAction }, commandId: string, requestHash: string): Promise<RecoveryResult> {
    if (!this.gui || run.gui !== true || !Number.isSafeInteger(run.generation) || run.generation! < 1) return { status: 'unknown' };
    try {
      const response = await this.gui().recoverForRun({ workspaceId: run.id, userId: input.userId,
        parentRunId: input.parentRunId, generation: run.generation! }, { providerToolCallId: input.providerToolCallId,
        action: command.action, payload: command.payload, timeoutMs: 5000, abortSignal: input.abortSignal });
      return recordedResult(input.toolName, command, commandId, requestHash,
        response ? { status: 'completed', requestHash, response } : undefined) ?? { status: 'unknown' };
    } catch {
      input.abortSignal?.throwIfAborted();
      return { status: 'unknown' };
    }
  }

  private async repeatRead(runId: string, command: WorkspaceCommand, toolName: string): Promise<RecoveryResult> {
    // A new observation is safe for status/output only. Never resubmit a cancellation or action.
    const observed = await this.router.invoke<unknown>({
      targetId: runId, action: command.action, payload: command.payload, timeoutMs: 5_000,
    }).catch(() => undefined);
    if (!isObject(observed) || typeof observed.status !== 'string' || !isObject(command.payload)
      || observed.commandId !== command.payload.commandId) return { status: 'unknown' };

    return successfulToolResult(toolName, observed);
  }
}

function recordedResult(
  toolName: string, command: WorkspaceCommand, commandId: string, requestHash: string, state?: CommandState,
): RecoveryResult | undefined {
  if (state?.status !== 'completed' || state.requestHash !== requestHash
    || state.response?.id !== commandId || state.response.action !== command.action
    || typeof state.response.success !== 'boolean') return undefined;

  const refusal = managedGitRefusalMessage(state.response);
  if (refusal) return {
    status: 'completed', executionStatus: 'failed',
    output: { error: refusal, code: 'managed_git_remote_refused' },
  };
  return state.response.success || isCompletedWorkspaceShellResponse(state.response)
    ? completedToolResult(toolName, command, state.response)
    : {
      status: 'completed', executionStatus: 'failed',
      output: { error: 'Workspace command failed', code: 'workspace_command_failed' },
    };
}

function completedToolResult(
  toolName: string, command: WorkspaceCommand, response: NonNullable<CommandState['response']>,
): RecoveryResult {
  const output = workspaceCommandOutput(command.payload, response);

  return successfulToolResult(toolName, output);
}

function canRepeatRead(command: WorkspaceCommand, requestHash: string, state?: CommandState): boolean {
  if (!['exec_status', 'exec_output'].includes(command.action) || !state) return false;
  if (state.status === 'not_found') return state.requestHash === undefined;

  return ['outcome_unknown', 'running'].includes(state.status) && state.requestHash === requestHash;
}

function successfulToolResult(name: string, payload: unknown): RecoveryResult {
  if (name === 'workspace_artifacts_publish') return publishedArtifactResult(payload);
  if (name !== 'workspace_gui_screenshot') {
    return { status: 'completed', executionStatus: 'succeeded', output: payload };
  }
  if (!isObject(payload) || typeof payload.image !== 'string' || !payload.image) {
    return { status: 'unknown' };
  }

  return {
    status: 'completed', executionStatus: 'succeeded',
    output: [{ type: 'input_image', detail: 'high', image_url: `data:image/png;base64,${payload.image}` }],
  };
}

function publishedArtifactResult(payload: unknown): RecoveryResult {
  if (!isObject(payload) || !Array.isArray(payload.artifacts) || !payload.artifacts.every(isObject)) {
    return { status: 'unknown' };
  }

  return {
    status: 'completed', executionStatus: 'succeeded',
    output: { artifacts: payload.artifacts.map(artifact => ({ type: 'file', ...artifact })) },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canRecoverRun(run: RecoveryRun, input: RecoveryInput): run is NonNullable<RecoveryRun> {
  if (!run?.durable || run.userId !== input.userId || run.parentRunId !== input.parentRunId || run.status !== 'running') {
    return false;
  }
  return true;
}
