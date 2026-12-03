import { markWorkspaceGuiControlBeforeSend } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import type { WorkspaceGuiDeliveryActor } from '../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { workspaceGuiInvocation } from '../../../../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import type { WorkspaceRunnerInvocationRouter } from '../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { HumanAuthorizationSession } from '../../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { WorkspaceGuiAppService, WorkspaceGuiRunCommand } from '../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiAppService.js';
import {
  isWorkspaceGuiAction, isWorkspaceGuiInputAction, isWorkspaceGuiObservationAction, type WorkspaceGuiAction,
  type WorkspaceGuiObservationAction
} from '../../../../../shared/domain/models/workspaces/WorkspaceGuiAction.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../../shared/utils/workspaceCommandIdentity.js';
import type { WorkspaceCommandResponse } from '../../../../../shared/utils/workspaceCommandResult.js';
import {
  sameGuiController, WorkspaceGuiControlError, type WorkspaceGuiBinding, type WorkspaceGuiControl,
  type WorkspaceGuiController, type WorkspaceGuiInputAction, type WorkspaceGuiPendingInput
} from '../../../domain/models/WorkspaceGuiControl.js';
import { WorkspaceGuiControlService } from './WorkspaceGuiControlService.js';
import type { WorkspaceGuiTerminalReceiptReader } from './WorkspaceGuiTerminalReceiptReader.js';
import type { WorkspaceGuiWaitAuthority } from '../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiWaitAuthority.js';

export type ReconciledGuiInput = WorkspaceCommandResponse & { controlRevision?: number };

interface Input<TAction extends WorkspaceGuiAction = WorkspaceGuiInputAction> {
  readonly action: TAction;
  readonly payload: unknown;
  readonly timeoutMs: number;
  readonly abortSignal?: AbortSignal;
}

/** One input path for trusted Run and authenticated-human adapters; it never owns another execution journal. */
export class WorkspaceGuiInputDispatcher implements WorkspaceGuiAppService {
  constructor(private readonly controls: WorkspaceGuiControlService, private readonly router: WorkspaceRunnerInvocationRouter,
    private readonly receipts: WorkspaceGuiTerminalReceiptReader) { }

  async requireSettledExecutor(binding: WorkspaceGuiBinding, signal?: AbortSignal): Promise<void> {
    const result = await this.router.invoke<{ version?: number; activity?: string }>({
      targetId: binding.workspaceId,
      workspaceExpectation: { ...binding }, action: 'workspace_gui_effect_status', payload: {}, timeoutMs: 15_000, abortSignal: signal
    })
      .catch(() => { throw new WorkspaceGuiControlError('activity_history_unavailable'); });
    if (result?.version !== 1) throw new WorkspaceGuiControlError('activity_history_unavailable');
    if (result.activity === 'activity_history_unavailable') throw new WorkspaceGuiControlError('activity_history_unavailable');
    if (result.activity === 'uncontained_activity') throw new WorkspaceGuiControlError('uncontained_activity');
    if (result.activity !== 'settled') throw new WorkspaceGuiControlError('activity_unresolved');
  }

  waitForRunControl(binding: WorkspaceGuiBinding, timeoutMs: number, signal?: AbortSignal, initialAuthority?: WorkspaceGuiWaitAuthority) {
    return this.controls.waitForRunControl(binding, timeoutMs, signal, initialAuthority);
  }

  async observeForRun(binding: WorkspaceGuiBinding, input: WorkspaceGuiRunCommand<WorkspaceGuiObservationAction>): Promise<WorkspaceCommandResponse> {
    input.abortSignal?.throwIfAborted();
    binding = { ...binding };
    input = snapshot(input);
    assertInvocation(input.providerToolCallId);
    if (!isWorkspaceGuiObservationAction(input.action)) throw new WorkspaceGuiControlError('invalid_control');
    const before = await this.controls.inspect(binding, input.abortSignal);
    if (before?.controller.kind === 'human') throw markWorkspaceGuiControlBeforeSend(new WorkspaceGuiControlError('control_conflict'));
    input.abortSignal?.throwIfAborted();
    try {
      await this.router.invoke(workspaceGuiInvocation({
        binding,
        commandId: workspaceCommandId(binding.parentRunId, input.providerToolCallId, input.action), action: input.action, payload: input.payload,
        actor: { version: 1, kind: 'run', runId: binding.parentRunId, providerToolCallId: input.providerToolCallId }
      }, input));
    } catch {
      // Only the original authenticated journal response can be published.
    }
    input.abortSignal?.throwIfAborted();
    const original = await this.recoverForRun(binding, input);
    if (!original) throw new WorkspaceGuiControlError('input_unresolved');

    return original;
  }

  async recoverForRun(binding: WorkspaceGuiBinding, input: WorkspaceGuiRunCommand): Promise<WorkspaceCommandResponse | null> {
    input.abortSignal?.throwIfAborted();
    binding = { ...binding };
    input = snapshot(input);
    assertInvocation(input.providerToolCallId);
    if (!isWorkspaceGuiAction(input.action)) throw new WorkspaceGuiControlError('invalid_control');
    const commandId = workspaceCommandId(binding.parentRunId, input.providerToolCallId, input.action);
    const requestHash = workspaceCommandHash(input.action, input.payload);
    const current = await this.controls.inspect(binding, input.abortSignal);
    const observation = isWorkspaceGuiObservationAction(input.action);
    if (observation && current?.controller.kind === 'human') throw new WorkspaceGuiControlError('control_conflict');
    if (isWorkspaceGuiInputAction(input.action) && matchesPendingRunInput(current, commandId, requestHash)) {
      return this.recoverPending(current, commandId, { ...input, action: input.action });
    }
    // An already released older command must never overwrite another controller's newer input.
    const receipt = await this.receipts.findOriginalTerminalReceipt(binding,
      { commandId, requestHash, action: input.action }, input.abortSignal);
    const after = await this.controls.inspect(binding, input.abortSignal);
    if (observation && (after?.controller.kind === 'human' || current?.epoch !== after?.epoch)) {
      throw new WorkspaceGuiControlError('control_conflict');
    }
    input.abortSignal?.throwIfAborted();

    return receipt?.response ?? null;
  }

  async dispatchForRun(binding: WorkspaceGuiBinding, input: Input & { readonly providerToolCallId: string }): Promise<WorkspaceCommandResponse> {
    input.abortSignal?.throwIfAborted();
    binding = { ...binding };
    input = snapshot(input);
    assertInvocation(input.providerToolCallId);
    if (!isWorkspaceGuiInputAction(input.action)) throw new WorkspaceGuiControlError('invalid_control');
    const controller: WorkspaceGuiController = { kind: 'run', runId: binding.parentRunId };
    const commandId = workspaceCommandId(binding.parentRunId, input.providerToolCallId, input.action);
    const current = await this.controls.claim(binding, controller, input.abortSignal);
    input.abortSignal?.throwIfAborted();
    if (current.pendingInput) return this.originalResult(current, controller, commandId, input);
    const admitted = await this.controls.admitForRun(binding, current.revision, input, input.abortSignal);

    return this.sendAdmitted(admitted, controller, input,
      { version: 1, kind: 'run', runId: binding.parentRunId, providerToolCallId: input.providerToolCallId });
  }

  /** Human controller claim/handoff is a separate explicit owner action, never automatic input behavior. */
  async dispatchForHuman(binding: WorkspaceGuiBinding, sessionId: string, expectedRevision: number,
    input: Input & { readonly operationId: string }, human: HumanAuthorizationSession, viewId: string, expectedEpoch?: number, onDeliveryStarted?: () => void): Promise<ReconciledGuiInput> {
    input.abortSignal?.throwIfAborted();
    binding = { ...binding };
    input = snapshot(input);
    human = { ...human };
    const controller: WorkspaceGuiController = { kind: 'human', sessionId };
    const admission = await this.controls.admitOrReadPending(binding, controller, expectedRevision, input, input.abortSignal, human, expectedEpoch);
    if (!admission.admitted) return this.originalResult(admission.control, controller, admission.commandId, input, human);

    return this.sendAdmitted(admission.control, controller, input,
      { version: 1, kind: 'human', session: human, viewId, operationId: input.operationId }, human, onDeliveryStarted);
  }

  async recoverStoredHumanInput(control: WorkspaceGuiControl, human: HumanAuthorizationSession, viewId: string, signal?: AbortSignal) {
    const recover = () => this.controls.reconcileWithReceipt(control.binding, control.revision, signal, human);
    try { return await recover(); }
    catch (error) {
      if (!isUnresolvedGuiInput(error) || control.controller.kind !== 'human' || !control.pendingInput) throw error;
      const { commandId, requestHash, action, epoch } = control.pendingInput;
      // Older supervisors and missing/unverifiable routes retain the hold. Only a supervisor
      // reporting an absent ID and supporting atomic cancellation can attempt this transition.
      if (!await this.canCancelMissing(control.binding, commandId, requestHash, signal)) throw error;
      // The guest can fence only an unclaimed ID. A running/uncertain claim stays intact.
      await this.router.invoke(workspaceGuiInvocation({
        binding: control.binding, action: 'gui_fence_pending',
        commandId: workspaceCommandId(commandId, requestHash, 'gui_fence_pending'), expectedEpoch: epoch,
        actor: { version: 1, kind: 'human', session: human, viewId, operationId: commandId },
        payload: { commandId, requestHash, action }
      }, { timeoutMs: 5000, abortSignal: signal }));
      // Only the independently authenticated original journal receipt releases the SQL hold.
      return recover();
    }
  }

  async dragSample(binding: WorkspaceGuiBinding, controllerId: string, session: HumanAuthorizationSession, viewId: string,
    sample: { operationId: string; epoch: number; sequence: number; x: number; y: number; release: boolean; buttonEdges?: Array<{ x: number; y: number }> }, signal?: AbortSignal) {
    const dragId = workspaceCommandId(binding.workspaceId,
      [binding.generation, sample.epoch, 'human', controllerId, sample.operationId].join(':'), 'gui_drag');
    // The actual socket owner validates the original hold and session immediately before forwarding.
    const reply = await this.router.invoke<{ accepted?: boolean }>(workspaceGuiInvocation({
      binding,
      commandId: workspaceCommandId(dragId, String(sample.sequence), 'gui_drag_progress'), action: 'gui_drag_progress',
      expectedEpoch: sample.epoch, actor: { version: 1, kind: 'human', session, viewId, operationId: sample.operationId },
      payload: {
        dragId, sequence: sample.sequence, x: sample.x, y: sample.y, release: sample.release,
        ...(sample.buttonEdges && { buttonEdges: sample.buttonEdges })
      }
    },
      { timeoutMs: 1500, abortSignal: signal }));
    return { accepted: reply?.accepted === true };
  }

  async observeForHuman(binding: WorkspaceGuiBinding, controllerId: string, operationId: string,
    input: Input<WorkspaceGuiObservationAction>, human: HumanAuthorizationSession, viewId: string): Promise<WorkspaceCommandResponse> {
    input.abortSignal?.throwIfAborted();
    binding = { ...binding };
    input = snapshot(input);
    human = { ...human };
    if (!isWorkspaceGuiObservationAction(input.action) || !/^[A-Za-z0-9_-]{1,128}$/.test(operationId)) {
      throw new WorkspaceGuiControlError('invalid_control');
    }
    const commandId = workspaceCommandId(binding.workspaceId,
      `${binding.generation}:human-observation:${controllerId}:${operationId}`, input.action);
    await this.controls.inspect(binding, input.abortSignal, human);
    try {
      await this.router.invoke(workspaceGuiInvocation({
        binding, commandId, action: input.action, payload: input.payload,
        actor: { version: 1, kind: 'human', session: human, viewId, operationId }
      }, input));
    } catch {
      // Observation publication still requires the authenticated original receipt.
    }
    input.abortSignal?.throwIfAborted();
    const receipt = await this.receipts.findOriginalTerminalReceipt(binding,
      { commandId, requestHash: workspaceCommandHash(input.action, input.payload), action: input.action }, input.abortSignal);
    await this.controls.inspect(binding, input.abortSignal, human);
    if (!receipt) throw new WorkspaceGuiControlError('input_unresolved');

    return receipt.response;
  }

  /** Recover the original terminal outcome. Only its current controller may fence a request lost before admission. */
  async recoverForHuman(binding: WorkspaceGuiBinding, controllerId: string, epoch: number,
    input: Input & { readonly operationId: string }, human: HumanAuthorizationSession, viewId?: string, admissionRevision?: number): Promise<WorkspaceCommandResponse | null> {
    input.abortSignal?.throwIfAborted();
    binding = { ...binding };
    input = snapshot(input);
    human = { ...human };
    assertHumanRecoveryInput(epoch, input);
    const controller: WorkspaceGuiController = { kind: 'human', sessionId: controllerId };
    const commandId = workspaceCommandId(binding.workspaceId,
      `${binding.generation}:${epoch}:human:${controllerId}:${input.operationId}`, input.action);
    let current = await this.controls.inspect(binding, input.abortSignal, human);
    if (viewId && admissionRevision !== undefined && current && !current.pendingInput &&
      current.revision === admissionRevision && current.epoch === epoch && sameGuiController(current.controller, controller)) {
      // The request may have been lost before admission. Reserve its exact identity with the
      // original CAS so a late delivery can only read its outcome. Recovery never dispatches it.
      const requestHash = workspaceCommandHash(input.action, input.payload);
      if (await this.canCancelMissing(binding, commandId, requestHash, input.abortSignal)) {
        const reservation = await this.controls.admitOrReadPending(binding, controller, admissionRevision, input, input.abortSignal, human);
        current = reservation.control;
      }
    }
    if (current?.pendingInput?.commandId === commandId) {
      try {
        assertPendingIdentity(current, controller, commandId, input);
        if (viewId) return (await this.recoverStoredHumanInput(current, human, viewId, input.abortSignal)).receipt.response;
        return await this.originalResult(current, controller, commandId, input, human);
      }
      catch (error) {
        input.abortSignal?.throwIfAborted();
        if (isUnresolvedGuiInput(error)) return null;
        throw error;
      }
    }
    const receipt = await this.receipts.findOriginalTerminalReceipt(binding,
      { commandId, requestHash: workspaceCommandHash(input.action, input.payload), action: input.action }, input.abortSignal);
    await this.controls.inspect(binding, input.abortSignal, human);

    return receipt?.response ?? null;
  }

  private async canCancelMissing(binding: WorkspaceGuiBinding, commandId: string, requestHash: string, signal?: AbortSignal) {
    const state = await this.router.invoke<{ status?: string; canFenceMissingGuiInput?: boolean }>({
      targetId: binding.workspaceId, action: 'command_status', payload: { commandId, requestHash },
      workspaceExpectation: { ...binding }, timeoutMs: 5000, abortSignal: signal
    });
    return state?.status === 'not_found' && state.canFenceMissingGuiInput === true;
  }

  private async sendAdmitted(admitted: WorkspaceGuiControl, controller: WorkspaceGuiController, input: Input, actor: WorkspaceGuiDeliveryActor,
    human?: HumanAuthorizationSession, onDeliveryStarted?: () => void): Promise<ReconciledGuiInput> {
    input.abortSignal?.throwIfAborted();
    if (!admitted.pendingInput) throw new WorkspaceGuiControlError('invalid_control');
    // Human admission has just committed its CAS and revalidated the session. The private
    // socket owner checks that same pending ID, epoch and live session at actual delivery.
    const current = human ? admitted : await this.controls.inspect(admitted.binding, input.abortSignal);
    if (current?.revision !== admitted.revision || current.epoch !== admitted.epoch) {
      throw new WorkspaceGuiControlError('control_conflict');
    }
    assertPendingIdentity(current, controller, admitted.pendingInput.commandId, input);
    input.abortSignal?.throwIfAborted();
    // A reconnect may redeliver only this exact journal-backed ID, never a replacement input.
    const delivery = this.router.invoke(workspaceGuiInvocation({
      binding: current.binding, commandId: current.pendingInput.commandId,
      action: input.action, payload: input.payload, actor, expectedEpoch: current.epoch
    }, input)).catch(() => undefined);
    onDeliveryStarted?.();
    if (human && input.action === 'gui_scroll' && this.receipts.supportsGuiReceiptWait?.(current.binding)) {
      return this.originalResult(current, controller, current.pendingInput.commandId, input, human, delivery);
    }
    // On a remote desktop the terminal journal record can exist while the delivery reply
    // is still crossing the network. Overlap its independent read with that return path.
    // Hover can already be visible when an early status probe races the journal.
    // Read once immediately after its delivery instead of queueing the next click behind two probes.
    if (human && input.action !== 'gui_drag' && input.action !== 'gui_move') {
      const finished = await new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(false), 110);
        void delivery.then(() => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      if (!finished) return this.originalResult(current, controller, current.pendingInput.commandId, input, human, delivery);
    }
    await delivery;

    return this.originalResult(current, controller, current.pendingInput.commandId, input, human, human ? delivery : undefined);
  }

  private async originalResult(control: WorkspaceGuiControl, controller: WorkspaceGuiController,
    commandId: string, input: Input, human?: HumanAuthorizationSession, delivery?: Promise<unknown>): Promise<ReconciledGuiInput> {
    input.abortSignal?.throwIfAborted();
    assertPendingIdentity(control, controller, commandId, input);
    const { receipt, control: released } = await this.controls.reconcileWithReceipt(control.binding, control.revision, input.abortSignal, human, delivery);
    // Only the committed release supplies the revision for the next human input.
    return human ? { ...receipt.response, controlRevision: released.revision } : receipt.response;
  }

  private async recoverPending(control: WorkspaceGuiControl, commandId: string, input: Input): Promise<WorkspaceCommandResponse | null> {
    try { return await this.originalResult(control, { kind: 'run', runId: control.binding.parentRunId }, commandId, input); }
    catch (error) {
      input.abortSignal?.throwIfAborted();
      if (isUnresolvedGuiInput(error)) return null;
      throw error;
    }
  }
}

function matchesPendingRunInput(control: WorkspaceGuiControl | null, commandId: string, requestHash: string): control is WorkspaceGuiControl {
  return control?.pendingInput?.commandId === commandId
    && control.pendingInput.requestHash === requestHash && control.controller.kind === 'run';
}

function assertHumanRecoveryInput(epoch: number, input: Input & { readonly operationId: string }): void {
  if (!Number.isSafeInteger(epoch) || epoch < 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(input.operationId)
    || !isWorkspaceGuiInputAction(input.action)) throw new WorkspaceGuiControlError('invalid_control');
}

function isUnresolvedGuiInput(error: unknown): boolean {
  return error instanceof WorkspaceGuiControlError && error.code === 'input_unresolved';
}

function snapshot<T extends Input<WorkspaceGuiAction>>(input: T): T {
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 2_147_483_647) {
    throw new WorkspaceGuiControlError('invalid_control');
  }
  return { ...input, payload: structuredClone(input.payload) };
}

function assertInvocation(value: string): void {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 512) throw new WorkspaceGuiControlError('invalid_control');
}

function assertPendingIdentity(control: WorkspaceGuiControl, controller: WorkspaceGuiController, commandId: string, input: Input):
  asserts control is WorkspaceGuiControl & { readonly pendingInput: WorkspaceGuiPendingInput } {
  const pending = control.pendingInput;
  if (!pending || !sameGuiController(control.controller, controller) || pending.commandId !== commandId
    || pending.action !== input.action || pending.requestHash !== workspaceCommandHash(input.action, input.payload)
    || pending.epoch !== control.epoch) throw new WorkspaceGuiControlError('input_unresolved');
}
