import { markWorkspaceGuiControlBeforeSend } from '../../../../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import type { WorkspaceRunAppService } from '../../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { performance } from 'node:perf_hooks';
import { waitForSharedPromise } from '../../../../../shared/runtime/waitForSharedPromise.js';
import type { WorkspaceGuiRunControlWaitResult } from '../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiAppService.js';
import {
  HumanAuthorizationSessionUnavailableError, type HumanAuthorizationSession,
  type HumanAuthorizationSessionLookup
} from '../../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { RunLifecycleLookup } from '../../../../../shared/application/services/runs/RunLifecycleLookup.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../../shared/utils/workspaceCommandIdentity.js';
import {
  admitGuiInput, assertGuiControl, handoffGuiControl, initialGuiControl, resolveGuiInput, sameGuiBinding,
  sameGuiController, WorkspaceGuiControlError, type WorkspaceGuiBinding, type WorkspaceGuiControl,
  type WorkspaceGuiController, type WorkspaceGuiInputAction
} from '../../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceGuiControlRepository } from '../../../domain/ports/repositories/WorkspaceGuiControlRepository.js';
import type { WorkspaceGuiCommandIdentity, WorkspaceGuiTerminalReceipt, WorkspaceGuiTerminalReceiptReader } from './WorkspaceGuiTerminalReceiptReader.js';
import { requireWorkspaceGuiRunAuthority } from './WorkspaceGuiRunAuthority.js';
import { MachineRouteUnavailableError } from '../../../../../shared/domain/errors/MachineRouteUnavailableError.js';
import { sameWorkspaceGuiWaitAuthority, type WorkspaceGuiWaitAuthority } from '../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiWaitAuthority.js';

type GuiReconciliation = { control: WorkspaceGuiControl; receipt: WorkspaceGuiTerminalReceipt };
type OriginalWheelReceiptReader = NonNullable<WorkspaceGuiTerminalReceiptReader['withOriginalWheelReceipt']>;

/** Closed product prerequisite: authority and durable admission only; this service cannot dispatch GUI input. */
export class WorkspaceGuiControlService {
  constructor(private readonly workspaces: Pick<WorkspaceRunAppService, 'requireActiveRun'> & Partial<Pick<WorkspaceRunAppService, 'readGuiControlWaitAuthority'>>,
    private readonly runs: RunLifecycleLookup, private readonly controls: WorkspaceGuiControlRepository,
    private readonly receipts?: WorkspaceGuiTerminalReceiptReader, private readonly humanSessions?: HumanAuthorizationSessionLookup) { }

  async inspect(binding: WorkspaceGuiBinding, signal?: AbortSignal, human?: HumanAuthorizationSession): Promise<WorkspaceGuiControl | null> {
    binding = { ...binding };
    human = human ? { ...human } : undefined;
    signal?.throwIfAborted();
    await this.authorize(binding, human);
    const state = await this.controls.find(binding);
    if (state) assertBoundControl(state, binding);
    await this.authorize(binding, human);
    signal?.throwIfAborted();

    return state;
  }

  async requireHumanReadAuthority(binding: WorkspaceGuiBinding, human: HumanAuthorizationSession, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await this.authorize({ ...binding }, { ...human });
    signal?.throwIfAborted();
  }

  /** A progress sample can only extend its existing human gesture. The runner socket
   * repeats the live permission and original-command checks immediately before delivery. */
  async requireHeldPointer(binding: WorkspaceGuiBinding, controllerId: string, epoch: number,
    operationId: string, session: HumanAuthorizationSession, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const [control] = await Promise.all([this.controls.find(binding), this.authorize(binding, session)]);
    signal?.throwIfAborted();
    const commandId = workspaceCommandId(binding.workspaceId,
      [binding.generation, epoch, 'human', controllerId, operationId].join(':'), 'gui_drag');
    if (control) assertBoundControl(control, binding);
    if (control?.controller.kind !== 'human' || control.controller.sessionId !== controllerId
      || control.epoch !== epoch || control.pendingInput?.action !== 'gui_drag'
      || control.pendingInput.epoch !== epoch || control.pendingInput.commandId !== commandId) {
      throw new WorkspaceGuiControlError('input_unresolved');
    }
  }

  /** Reconcile at most one interrupted typed request with its original protected journal.
   * The final controller CAS checks all holds again under the workspace lock. */
  async reconcileActivity(binding: WorkspaceGuiBinding, human: HumanAuthorizationSession, signal?: AbortSignal): Promise<void> {
    if (!this.controls.findUnsettledJournalActivity) return;
    binding = { ...binding };
    human = { ...human };
    signal?.throwIfAborted();
    await this.authorize(binding, human);
    const held = await this.controls.findUnsettledJournalActivity(binding);
    if (!held) return;
    const receipt = await this.receipts?.findOriginalTerminalReceipt(binding,
      { commandId: held.operationId, action: held.action, requestHash: held.requestHash }, signal);
    if (!receipt || !sameGuiBinding(receipt.binding, binding) || receipt.status !== 'completed'
      || receipt.commandId !== held.operationId || receipt.requestHash !== held.requestHash
      || !this.controls.settleActivity) throw new WorkspaceGuiControlError('activity_unresolved');
    assertTerminalResponse(receipt, held.operationId, held.action);
    await this.authorize(binding, human);
    signal?.throwIfAborted();
    await this.controls.settleActivity(binding, held);
  }

  /** Durable controller epochs prove handback even if another API instance completes the whole cycle between polls. */
  async waitForRunControl(binding: WorkspaceGuiBinding, timeoutMs: number, signal?: AbortSignal, initialAuthority?: WorkspaceGuiWaitAuthority): Promise<WorkspaceGuiRunControlWaitResult> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw new WorkspaceGuiControlError('invalid_control');
    binding = { ...binding };
    signal?.throwIfAborted();
    const deadline = performance.now() + timeoutMs;
    const expiry = new AbortController();
    const waiting = signal ? AbortSignal.any([signal, expiry.signal]) : expiry.signal;
    const timer = setTimeout(() => expiry.abort(new Error('Workspace GUI control wait expired')), timeoutMs);
    let poll: ReturnType<typeof setTimeout> | undefined;
    const read = this.controlWaitReader(binding, waiting, initialAuthority);
    try {
      let previous = (await read()).state;
      // Only handoffGuiControl advances epoch, and its only Run controller is
      // binding.parentRunId. A Runâ†’same Run epoch gap >=2 necessarily includes
      // human control. Initial absence also needs at least human1â†’Run2.
      const epochStep = previous?.controller.kind === 'human' ? 1 : 2;
      const minimumEpoch = (previous?.epoch ?? 0) + epochStep;
      if (!Number.isSafeInteger(minimumEpoch)) throw new WorkspaceGuiControlError('control_conflict');
      for (; ;) {
        signal?.throwIfAborted();
        if (performance.now() >= deadline) return { status: 'timed_out' };
        await waitForSharedPromise(new Promise<void>(resolve => { poll = setTimeout(resolve, Math.min(250, deadline - performance.now())); }), waiting);
        clearTimeout(poll);
        poll = undefined;
        const observation = await read(), current = observation.state;
        signal?.throwIfAborted();
        if (performance.now() >= deadline) return { status: 'timed_out' };
        if (previous && (!current || current.epoch < previous.epoch || current.revision < previous.revision
          || current.revision - previous.revision < current.epoch - previous.epoch
          || current.epoch === previous.epoch + 1 && sameGuiController(current.controller, previous.controller)
          || current.epoch === previous.epoch && !sameGuiController(current.controller, previous.controller))) {
          throw new WorkspaceGuiControlError('control_conflict');
        }
        if (observation.routeReady && current?.controller.kind === 'run' && current.controller.runId === binding.parentRunId
          && current.epoch >= minimumEpoch && !current.pendingInput) {
          return { status: 'run_control', generation: binding.generation, epoch: current.epoch, revision: current.revision };
        }
        previous = current;
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (expiry.signal.aborted || performance.now() >= deadline) return { status: 'timed_out' };
      throw error;
    } finally {
      clearTimeout(timer);
      clearTimeout(poll);
    }
  }

  private controlWaitReader(binding: WorkspaceGuiBinding, waiting: AbortSignal, initialAuthority?: WorkspaceGuiWaitAuthority) {
    let authority = initialAuthority ? structuredClone(initialAuthority) : undefined;
    return () => waitForSharedPromise((async () => {
      const local = this.workspaces.readGuiControlWaitAuthority;
      if (!local) return { state: await this.inspect(binding, waiting), routeReady: true };
      const before = await local.call(this.workspaces, binding.workspaceId, binding.userId, binding.parentRunId);
      if (before.run.generation !== binding.generation || authority && !sameWorkspaceGuiWaitAuthority(authority, before)) throw new WorkspaceGuiControlError('authority_unavailable');
      authority ??= structuredClone(before);
      // Capture SQL epoch before a route-dependent read. An unavailable transport never resets this baseline.
      const state = await this.controls.find(binding);
      if (state) assertBoundControl(state, binding);
      const routeReady = await this.routeIsReady(binding);
      const after = await local.call(this.workspaces, binding.workspaceId, binding.userId, binding.parentRunId);
      if (!sameWorkspaceGuiWaitAuthority(authority, after)) throw new WorkspaceGuiControlError('authority_unavailable');
      waiting.throwIfAborted();
      return { state, routeReady };
    })(), waiting);
  }

  private async routeIsReady(binding: WorkspaceGuiBinding): Promise<boolean> {
    try {
      await this.authorize(binding);
      return true;
    } catch (error) {
      if (error instanceof MachineRouteUnavailableError) return false;
      throw error;
    }
  }

  async claim(binding: WorkspaceGuiBinding, controller: WorkspaceGuiController, signal?: AbortSignal,
    human?: HumanAuthorizationSession): Promise<WorkspaceGuiControl> {
    human = human ? { ...human } : undefined;
    signal?.throwIfAborted();
    const proposed = initialGuiControl(binding, controller);
    await this.authorize(proposed.binding, human);
    const current = await this.controls.find(proposed.binding);
    if (current) {
      assertBoundControl(current, proposed.binding);
      if (controller.kind === 'run' && current.controller.kind === 'human') throw markWorkspaceGuiControlBeforeSend(new WorkspaceGuiControlError('control_conflict'));
      if (!sameGuiController(current.controller, proposed.controller)) throw new WorkspaceGuiControlError('control_conflict');
      await this.authorize(proposed.binding, human);
      signal?.throwIfAborted();
      return current;
    }

    return this.save(null, proposed, signal, human);
  }

  async handoff(binding: WorkspaceGuiBinding, expectedRevision: number,
    nextController: WorkspaceGuiController, signal?: AbortSignal, human?: HumanAuthorizationSession): Promise<WorkspaceGuiControl> {
    binding = { ...binding };
    nextController = { ...nextController };
    human = human ? { ...human } : undefined;
    const current = await this.current(binding, signal, human);
    return this.save(current, handoffGuiControl(current, expectedRevision, nextController), signal, human);
  }

  async admit(binding: WorkspaceGuiBinding, controller: WorkspaceGuiController, expectedRevision: number,
    input: { readonly operationId: string; readonly action: WorkspaceGuiInputAction; readonly payload: unknown },
    signal?: AbortSignal, human?: HumanAuthorizationSession): Promise<WorkspaceGuiControl> {
    const result = await this.admitOrReadPending(binding, controller, expectedRevision, input, signal, human);
    if (!result.admitted) {
      if (result.control.revision !== expectedRevision || !sameGuiController(result.control.controller, controller)) {
        throw new WorkspaceGuiControlError('control_conflict');
      }
      throw new WorkspaceGuiControlError('input_unresolved');
    }
    return result.control;
  }

  async admitOrReadPending(binding: WorkspaceGuiBinding, controller: WorkspaceGuiController, expectedRevision: number,
    input: { readonly operationId: string; readonly action: WorkspaceGuiInputAction; readonly payload: unknown },
    signal?: AbortSignal, human?: HumanAuthorizationSession, expectedEpoch?: number) {
    human = human ? { ...human } : undefined;
    signal?.throwIfAborted();
    binding = { ...binding };
    controller = { ...controller };
    const { operationId, action } = input, requestHash = workspaceCommandHash(action, input.payload);
    if (controller.kind !== 'human' || typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(operationId)) {
      throw new WorkspaceGuiControlError('invalid_control');
    }
    const current = await this.readForInput(binding, signal, human);
    if (!current) throw new WorkspaceGuiControlError('control_conflict');
    if (expectedEpoch !== undefined && current.epoch !== expectedEpoch) throw new WorkspaceGuiControlError('control_conflict');
    const commandId = workspaceCommandId(binding.workspaceId,
      `${binding.generation}:${current.epoch}:human:${controller.sessionId}:${operationId}`, action);
    if (current.pendingInput) return { admitted: false, control: current, commandId };
    const next = admitGuiInput(current, expectedRevision, controller,
      { commandId, requestHash, action, epoch: current.epoch });

    return { admitted: true, control: await this.commitAuthorized(current, next, signal, human), commandId };
  }

  /** Preserve the existing durable Run/tool-call identity so Run recovery reads the original journal record. */
  async admitForRun(binding: WorkspaceGuiBinding, expectedRevision: number,
    input: { readonly providerToolCallId: string; readonly action: WorkspaceGuiInputAction; readonly payload: unknown },
    signal?: AbortSignal): Promise<WorkspaceGuiControl> {
    signal?.throwIfAborted();
    binding = { ...binding };
    const { providerToolCallId, action } = input, requestHash = workspaceCommandHash(action, input.payload);
    if (typeof providerToolCallId !== 'string' || providerToolCallId.trim().length === 0 || providerToolCallId.length > 512) {
      throw new WorkspaceGuiControlError('invalid_control');
    }
    const commandId = workspaceCommandId(binding.parentRunId, providerToolCallId, action);
    const current = await this.current(binding, signal);
    if (current.controller.kind === 'human') throw markWorkspaceGuiControlBeforeSend(new WorkspaceGuiControlError('control_conflict'));
    const next = admitGuiInput(current, expectedRevision, { kind: 'run', runId: binding.parentRunId },
      { commandId, requestHash, action, epoch: current.epoch });

    return this.save(current, next, signal);
  }

  /** Missing, running, unknown, stale and malformed receipts leave the durable slot held. */
  async reconcile(binding: WorkspaceGuiBinding, expectedRevision: number, signal?: AbortSignal,
    human?: HumanAuthorizationSession): Promise<WorkspaceGuiControl> {
    return (await this.reconcileWithReceipt(binding, expectedRevision, signal, human)).control;
  }

  /** Return only the exact trusted journal response used to release this input. */
  async reconcileWithReceipt(binding: WorkspaceGuiBinding, expectedRevision: number, signal?: AbortSignal,
    human?: HumanAuthorizationSession, delivery?: Promise<unknown>): Promise<GuiReconciliation> {
    binding = { ...binding };
    human = human ? { ...human } : undefined;
    let current: WorkspaceGuiControl | null;
    if (delivery && human) {
      signal?.throwIfAborted();
      current = await this.controls.find(binding);
      const readWheel = this.receipts?.withOriginalWheelReceipt?.bind(this.receipts);
      if (current?.pendingInput?.action === 'gui_scroll' && current.controller?.kind === 'human'
        && current.revision === expectedRevision && readWheel) {
        try { assertBoundControl(current, binding); }
        catch (error) {
          // A malformed or foreign persisted row must not trigger a guest query or expose its state.
          await this.authorize(binding, human);
          signal?.throwIfAborted();
          throw error;
        }
        return this.reconcileHumanWheel(current, current.pendingInput, human, delivery, signal, readWheel);
      }
      await this.authorizeInputControl(binding, current, signal, human);
    } else {
      current = await this.current(binding, signal, human);
    }
    if (!current || current.revision !== expectedRevision || !current.pendingInput) throw new WorkspaceGuiControlError('control_conflict');
    const reader = this.receipts, pending = current.pendingInput;
    if (!reader) throw new WorkspaceGuiControlError('receipt_unavailable');
    const receipt = await readDuringDelivery(mode =>
      reader.findOriginalTerminalReceipt({ ...binding }, { ...pending }, signal, mode), delivery, signal);
    signal?.throwIfAborted();
    assertOriginalTerminalReceipt(current, receipt);
    const control = await this.save(current, resolveGuiInput(current, expectedRevision), signal, human);

    return { control, receipt };
  }

  private reconcileHumanWheel(held: WorkspaceGuiControl, input: WorkspaceGuiCommandIdentity, session: HumanAuthorizationSession,
    delivery: Promise<unknown>, signal: AbortSignal | undefined, readWheel: OriginalWheelReceiptReader): Promise<GuiReconciliation> {
    return readDuringDelivery(mode => readWheel({ ...held.binding }, { ...input }, signal, mode, {
      requireHumanSession: () => this.authorizeHuman(held.binding, session),
      consume: async receipt => {
        // Start the fenced release as soon as the reader verifies this workspace, parent and human session.
        // commitAuthorized rechecks all three after the CAS before returning the receipt.
        assertOriginalTerminalReceipt(held, receipt);
        const control = await this.commitAuthorized(held, resolveGuiInput(held, held.revision), signal, session);
        return { control, receipt };
      },
    }, delivery), delivery, signal);
  }

  /** The query uses the complete workspace binding. Verify live authority before using
   * the row to admit input or read its original receipt. The later CAS fences handoff. */
  private async readForInput(binding: WorkspaceGuiBinding, signal?: AbortSignal, human?: HumanAuthorizationSession) {
    signal?.throwIfAborted();
    const control = await this.controls.find(binding);
    await this.authorizeInputControl(binding, control, signal, human);
    return control;
  }

  private async authorizeInputControl(binding: WorkspaceGuiBinding, control: WorkspaceGuiControl | null,
    signal?: AbortSignal, human?: HumanAuthorizationSession): Promise<void> {
    await this.authorize(binding, human);
    signal?.throwIfAborted();
    if (control) assertBoundControl(control, binding);
  }

  private async current(binding: WorkspaceGuiBinding, signal?: AbortSignal, human?: HumanAuthorizationSession): Promise<WorkspaceGuiControl> {
    signal?.throwIfAborted();
    await this.authorize(binding, human);
    const current = await this.controls.find(binding);
    if (!current) throw new WorkspaceGuiControlError('control_conflict');
    assertBoundControl(current, binding);
    signal?.throwIfAborted();

    return current;
  }

  private async save(expected: WorkspaceGuiControl | null, next: WorkspaceGuiControl, signal?: AbortSignal,
    human?: HumanAuthorizationSession): Promise<WorkspaceGuiControl> {
    signal?.throwIfAborted();
    await this.authorize(next.binding, human);
    return this.commitAuthorized(expected, next, signal, human);
  }

  private async commitAuthorized(expected: WorkspaceGuiControl | null, next: WorkspaceGuiControl, signal?: AbortSignal,
    human?: HumanAuthorizationSession): Promise<WorkspaceGuiControl> {
    signal?.throwIfAborted();
    // CAS is the commit boundary. Cancellation after it starts cannot undo a committed admission or receipt-based release.
    if (!await this.controls.compareAndSwap(expected, next)) throw new WorkspaceGuiControlError('control_conflict');
    // Late revocation refuses publication. Already committed holds are deliberately retained.
    await this.authorize(next.binding, human);
    return next;
  }

  private async authorize(binding: WorkspaceGuiBinding, human?: HumanAuthorizationSession): Promise<void> {
    await requireWorkspaceGuiRunAuthority(this.workspaces, this.runs, binding);
    if (human) await this.authorizeHuman(binding, human);
  }

  private async authorizeHuman(binding: WorkspaceGuiBinding, human: HumanAuthorizationSession): Promise<void> {
    if (human.userId !== binding.userId || !this.humanSessions) throw new HumanAuthorizationSessionUnavailableError();
    await this.humanSessions.requireActive(human);
  }
}

async function readDuringDelivery<T>(read: (mode?: 'once') => Promise<T | null>,
  delivery: Promise<unknown> | undefined, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  let result = await read(delivery ? 'once' : undefined);
  if (!result && delivery) {
    // Only an inconclusive early read waits for delivery. Both reads use the original command identity.
    await delivery;
    signal?.throwIfAborted();
    result = await read();
  }
  if (!result) {
    signal?.throwIfAborted();
    throw new WorkspaceGuiControlError('input_unresolved');
  }

  return result;
}

function assertOriginalTerminalReceipt(control: WorkspaceGuiControl, receipt: WorkspaceGuiTerminalReceipt | null): asserts receipt is WorkspaceGuiTerminalReceipt {
  const input = control.pendingInput;
  if (!receipt?.binding || !input || !sameGuiBinding(receipt.binding, control.binding) || receipt.status !== 'completed'
    || receipt.commandId !== input.commandId || receipt.requestHash !== input.requestHash) throw new WorkspaceGuiControlError('input_unresolved');
  assertTerminalResponse(receipt, input.commandId, input.action);
}

function assertTerminalResponse(receipt: WorkspaceGuiTerminalReceipt, commandId: string, action: string): void {
  if (receipt.response?.id !== commandId || receipt.response.action !== action
    || typeof receipt.response.success !== 'boolean') throw new WorkspaceGuiControlError('input_unresolved');
}

function assertBoundControl(control: WorkspaceGuiControl, binding: WorkspaceGuiBinding): void {
  assertGuiControl(control);
  if (!sameGuiBinding(control.binding, binding)) throw new WorkspaceGuiControlError('control_conflict');
}
