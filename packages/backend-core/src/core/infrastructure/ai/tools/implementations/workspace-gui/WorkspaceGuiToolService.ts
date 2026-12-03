import { consumeFreshGuiActivityClaim, isWorkspaceGuiControlBeforeSend } from '../../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { workspaceCommandId } from '../../../../../../shared/utils/workspaceCommandIdentity.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable, optional } from "inversify";
import { LoggerService } from "../../../../../../main.js";
import { ConfigService } from "@gaia-framework/config";
import { WorkspaceRunAppService } from "../../../../../../shared/application/services/workspaces/WorkspaceRunAppService.js";
import { SharedTypes } from "../../../../../../shared/di/types.js";
import CoreTypes from "../../../../di/types.js";
import { WorkspaceRunnerInvocationRouter } from "../../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js";
import { parseWorkspaceRunnerProvider, type WorkspaceRun } from "../../../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import type { WorkspaceGuiAppService } from '../../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiAppService.js';
import { isWorkspaceGuiInputAction, isWorkspaceGuiObservationAction } from '../../../../../../shared/domain/models/workspaces/WorkspaceGuiAction.js';
import type { WorkspaceCommandResponse } from '../../../../../../shared/utils/workspaceCommandResult.js';
import { RunRecoveryRequiredError } from '../../../../../domain/errors/RunRecoveryRequiredError.js';
import { WorkspaceCapacityFullError } from '../../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import { WorkspaceCapabilityUnavailableError } from '../../../../../../shared/domain/errors/WorkspaceCapabilityUnavailableError.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';
import { performance } from 'node:perf_hooks';
import { waitForSharedPromise } from '../../../../../../shared/runtime/waitForSharedPromise.js';
import { z } from 'zod';

const pointerInteger = z.number().int();

@injectable()
export class WorkspaceGuiToolService {
  constructor(
    @inject(SharedTypes.WorkspaceRunAppService) private readonly workspaceRunAppService: WorkspaceRunAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(SharedTypes.WorkspaceRunnerInvocationRouter) private readonly invocationRouter: WorkspaceRunnerInvocationRouter,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(SharedTypes.WorkspaceGuiAppService) @optional() private readonly gui?: WorkspaceGuiAppService,
  ) { }

  async startGuiRun(userId: string, conversationId?: string | null, context?: ToolExecutionContext) {
    if (!context?.runId) throw new Error('Workspace execution requires an active AI Run');
    const runnerImage = this.configService.getOptionalString('workspace-executor.guiImage') ?? "gaia-workspace-executor-gui:latest";
    const runnerProvider = parseWorkspaceRunnerProvider(
      this.configService.getOptionalString('workspace-executor.provider') ?? "docker",
    );
    const { run } = await this.startGuiWorkspace({
      userId: userId,
      conversationId: conversationId ?? undefined,
      runnerImage,
      runnerProvider,
      parentRunId: context.runId,
      abortSignal: context.abortSignal,
      durable: context.execution?.durable,
      requiresGui: true,
    });

    this.loggerService.info(`Started GUI workspace run with ID ${run.id} for user ${userId} using runner image ${runnerImage} on provider ${runnerProvider}`);

    return { version: 1, runId: run.id, status: run.status };
  }

  private async startGuiWorkspace(args: Parameters<WorkspaceRunAppService['startRun']>[0]) {
    try { return await this.workspaceRunAppService.startRun(args); }
    catch (error) {
      if (error instanceof WorkspaceCapacityFullError) {
        throw new ToolExecutionFailure('computer_capacity_full', false, 'not_executed',
          'The Computer is full. Start a new workspace after capacity is released.', { cause: error });
      }
      if (error instanceof WorkspaceCapabilityUnavailableError) {
        throw new ToolExecutionFailure('workspace_gui_unavailable', false, 'not_executed',
          'Workspace profile does not support GUI execution', { cause: error });
      }
      throw error;
    }
  }

  async click(runId: string, x: number, y: number, button: number = 1, context?: ToolExecutionContext) {
    pointerInteger.parse(button);
    return this.invoke(runId, "gui_click", { x, y, button }, 10000, context);
  }

  async type(runId: string, text: string, context?: ToolExecutionContext) {
    return this.invoke(runId, "gui_type", { text }, 10000, context);
  }

  async screenshot(runId: string, context?: ToolExecutionContext) {
    const result = await this.invoke<{ image?: string }>(
      runId,
      "gui_screenshot",
      {},
      15000,
      context,
    );
    const base64Image = result?.image;
    if (!base64Image) {
      throw new Error("No image data received from runner agent");
    }

    return [{
      type: "input_image",
      detail: "high",
      image_url: `data:image/png;base64,${base64Image}`
    }]
  }

  async displayInfo(runId: string, context?: ToolExecutionContext) {
    return this.invoke(runId, "gui_display_info", {}, 5000, context);
  }

  async doubleClick(runId: string, x: number, y: number, context?: ToolExecutionContext) {
    return this.invoke(runId, "gui_double_click", { x, y }, 10000, context);
  }

  async scroll(runId: string, x: number, y: number, scroll_x: number = 0, scroll_y: number = 0, context?: ToolExecutionContext) {
    pointerInteger.parse(scroll_x);
    pointerInteger.parse(scroll_y);
    return this.invoke(runId, "gui_scroll", { x, y, scroll_x, scroll_y }, 10000, context);
  }

  async drag(runId: string, path: Array<{ x: number, y: number }>, context?: ToolExecutionContext) {
    return this.invoke(runId, "gui_drag", { path }, 15000, context);
  }

  async move(runId: string, x: number, y: number, context?: ToolExecutionContext) {
    return this.invoke(runId, "gui_move", { x, y }, 10000, context);
  }

  async keypress(runId: string, keys: string[], context?: ToolExecutionContext) {
    return this.invoke(runId, "gui_keypress", { keys }, 10000, context);
  }

  async wait(runId: string, ms: number, context?: ToolExecutionContext, until?: 'run_control') {
    if (until === undefined) return this.invoke(runId, 'gui_wait', { ms }, ms + 5000, context);
    if (until !== 'run_control' || !Number.isSafeInteger(ms) || ms < 1 || ms > 300_000) {
      throw new ToolExecutionFailure('workspace_gui_wait_invalid', false, 'not_executed', 'Control handback wait requires 1 to 300000 milliseconds.');
    }
    assertGuiContext(context);
    if (!context.runId || !context.invocation?.providerToolCallId) {
      throw new ToolExecutionFailure('workspace_gui_wait_unavailable', false, 'not_executed', 'Control handback wait requires an authenticated Run invocation.');
    }
    const parentRunId = context.runId;
    context = { ...context, invocation: { ...context.invocation } };
    const caller = context.abortSignal;
    caller?.throwIfAborted();
    // One budget includes the first authority lookup, not just control polling.
    const deadline = performance.now() + ms, expiry = new AbortController();
    const signal = caller ? AbortSignal.any([caller, expiry.signal]) : expiry.signal;
    const timer = setTimeout(() => expiry.abort(new Error('Workspace GUI control wait expired')), ms);
    try {
      const { run, authority } = await this.getHandbackWaitAuthority(runId, context.userId, parentRunId, signal);
      signal.throwIfAborted();
      const remaining = Math.floor(deadline - performance.now());
      if (remaining < 1) return { status: 'timed_out' };
      if (!run.durable || !this.gui?.waitForRunControl) {
        throw new ToolExecutionFailure('workspace_gui_wait_unavailable', false, 'not_executed', 'Durable GUI control handback wait is unavailable.');
      }
      const { gui, binding } = this.durableInvocation(run, {}, remaining, context);
      const result = await waitForSharedPromise(gui.waitForRunControl!(binding, remaining, signal, authority), signal);
      caller?.throwIfAborted();
      return performance.now() >= deadline ? { status: 'timed_out' } : result;
    } catch (error) {
      caller?.throwIfAborted();
      if (expiry.signal.aborted || performance.now() >= deadline) return { status: 'timed_out' };
      throw new ToolExecutionFailure('workspace_gui_control_wait_unavailable', false, 'not_executed', 'GUI control handback could not be verified.', { cause: error });
    } finally { clearTimeout(timer); }
  }

  private async getHandbackWaitAuthority(runId: string, userId: string, parentRunId: string, signal: AbortSignal) {
    const readAuthority = this.workspaceRunAppService.readGuiControlWaitAuthority;
    const authority = readAuthority
      ? await waitForSharedPromise(readAuthority.call(this.workspaceRunAppService, runId, userId, parentRunId), signal)
      : undefined;
    if (readAuthority && !authority?.run) throw new Error('GUI wait authority is unavailable');
    const run = authority?.run ?? await waitForSharedPromise(this.workspaceRunAppService.requireActiveRun(runId, userId, parentRunId), signal);

    return { run, authority };
  }

  async getVncPassword(runId: string, userId: string, context?: ToolExecutionContext) {
    if (!context?.userId || context.userId !== userId || !context.runId) {
      throw new Error('Workspace GUI execution requires an authenticated Run');
    }
    const run = await this.workspaceRunAppService.requireActiveRun(runId, context.userId, context.runId);
    if (context.execution?.durable && !run.durable) throw new Error('Durable execution requires a journal-backed workspace');
    throw new ToolExecutionFailure('workspace_gui_unavailable', false, 'not_executed',
      'GUI connection credentials are not available through AI tools');
  }

  private async invoke<T = unknown>(
    runId: string,
    action: string,
    payload: unknown,
    timeoutMs: number,
    context?: ToolExecutionContext,
  ): Promise<T> {
    assertGuiContext(context);
    context = { ...context, ...(context.invocation ? { invocation: { ...context.invocation } } : {}) };
    payload = structuredClone(payload);
    const run = await this.workspaceRunAppService.requireActiveRun(runId, context.userId, context.runId);
    if (isDurableGuiExecution(context) && !run.durable) throw new Error('Durable execution requires a journal-backed workspace');
    if (run.durable) return this.invokeDurable<T>(run, action, payload, timeoutMs, context);

    return this.invocationRouter.invoke<T>({ targetId: runId, action, payload, timeoutMs, abortSignal: context.abortSignal });
  }

  private async invokeDurable<T>(run: WorkspaceRun, action: string, payload: unknown,
    timeoutMs: number, context: ToolExecutionContext): Promise<T> {
    const { gui, binding, input } = this.durableInvocation(run, payload, timeoutMs, context);
    let response: WorkspaceCommandResponse;
    try {
      if (isWorkspaceGuiInputAction(action)) response = await gui.dispatchForRun(binding, { ...input, action });
      else if (isWorkspaceGuiObservationAction(action)) response = await gui.observeForRun(binding, { ...input, action });
      else throw new Error('Unsupported durable GUI action');
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      if (isWorkspaceGuiControlBeforeSend(error) && consumeFreshGuiActivityClaim({
        targetId: run.id, action, payload, timeoutMs, workspaceExpectation: binding,
        idempotencyKey: workspaceCommandId(binding.parentRunId, input.providerToolCallId, action),
        workspaceGuiFreshClaim: context.workspaceGuiFreshClaim,
      })) throw new ToolExecutionFailure('workspace_gui_control_held', false, 'not_executed',
        'Workspace command was refused before execution because GUI control belongs to the human controller.');
      throw new RunRecoveryRequiredError('workspace_command_unresolved', { cause: error });
    }
    if (!response.success) throw new ToolExecutionFailure('workspace_gui_action_failed', false, 'unknown',
      'The GUI action failed. Review the current desktop before issuing a corrected action.');

    return response.payload as T;
  }

  private durableInvocation(run: WorkspaceRun, payload: unknown, timeoutMs: number, context: ToolExecutionContext) {
    if (!this.gui || !context.runId || !context.invocation?.providerToolCallId
      || !Number.isSafeInteger(run.generation) || run.generation! < 1 || run.gui !== true) {
      // A resumed invocation may already have durable admission. Missing composition cannot prove non-execution.
      throw new RunRecoveryRequiredError('workspace_command_unresolved');
    }
    const binding = { workspaceId: run.id, userId: context.userId, parentRunId: context.runId, generation: run.generation! };
    const input = { providerToolCallId: context.invocation.providerToolCallId, payload, timeoutMs, abortSignal: context.abortSignal };
    return { gui: this.gui, binding, input };
  }
}

function assertGuiContext(context: ToolExecutionContext | undefined): asserts context is ToolExecutionContext & { userId: string } {
  if (!context?.userId) throw new Error('Workspace GUI execution requires an authenticated Run');
}

function isDurableGuiExecution(context: ToolExecutionContext): boolean | undefined {
  return context.execution?.durable;
}
