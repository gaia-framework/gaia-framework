import { setTimeout as delay } from 'node:timers/promises';
import type { WorkspacePerformanceSample } from '@gaia-framework/workspace-machine-protocol';
import { workspaceGuiHumanControllerId } from './WorkspaceGuiHumanIdentity.js';
import type { HumanAuthorizationSession, HumanAuthorizationSessionLookup } from '../../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { WorkspaceRunAppService } from '../../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceCommandResponse } from '../../../../../shared/utils/workspaceCommandResult.js';
import {
  sameGuiController, WorkspaceGuiControlError, type WorkspaceGuiBinding, type WorkspaceGuiControl,
  type WorkspaceGuiInputAction
} from '../../../domain/models/WorkspaceGuiControl.js';
import { WorkspaceGuiControlService } from './WorkspaceGuiControlService.js';
import { WorkspaceGuiInputDispatcher, type ReconciledGuiInput } from './WorkspaceGuiInputDispatcher.js';
import type { WorkspaceExecutionProfiles } from '../../../domain/ports/providers/WorkspaceExecutionProfiles.js';

export interface WorkspaceGuiHumanView {
  readonly viewId: string;
  readonly generation: number;
  readonly parentRunId: string;
}
export type DesktopPointerSample = { operationId: string; epoch: number; sequence: number; x: number; y: number; release: boolean; buttonEdges?: Array<{ x: number; y: number }> };
export type ContinueDesktopPointer = (sample: DesktopPointerSample) => Promise<{ accepted: boolean }>;
export interface WorkspaceGuiHumanInput {
  readonly operationId: string;
  readonly action: WorkspaceGuiInputAction;
  readonly payload: unknown;
}
export interface WorkspaceGuiHumanState {
  readonly binding: WorkspaceGuiBinding;
  readonly controllerId: string;
  readonly control: WorkspaceGuiControl | null;
}

export class WorkspaceGuiHumanAccessError extends Error {
  constructor(readonly code: 'workspace_not_found' | 'workspace_gui_binding_stale' | 'workspace_gui_unavailable' | 'desktop_frame_rate_unavailable') {
    super(code);
    this.name = 'WorkspaceGuiHumanAccessError';
  }
}

/** Owner-scoped human use cases; session and workspace authority are never supplied by the HTTP body. */
export class WorkspaceGuiHumanService {
  constructor(private readonly workspaces: Pick<WorkspaceRunAppService, 'inspectOwnedRun' | 'readGuiControlWaitAuthority'>,
    private readonly sessions: HumanAuthorizationSessionLookup, private readonly controls: WorkspaceGuiControlService,
    private readonly dispatcher: WorkspaceGuiInputDispatcher, private readonly profiles: WorkspaceExecutionProfiles,
    private readonly samples?: (computerId: string, owner: string) => Promise<readonly WorkspacePerformanceSample[]>) { }

  async inspect(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView,
    signal?: AbortSignal): Promise<WorkspaceGuiHumanState & { profileId: string }> {
    const actor = await this.actor(workspaceId, session, view, signal);
    const control = await this.controls.inspect(actor.binding, signal, actor.session);
    return { binding: actor.binding, profileId: actor.profileId, controllerId: actor.controllerId, control };
  }

  /** A missing route may mask a stopped Run or revoked machine. This read can only permit waiting. */
  async requireVideoWaitAuthority(binding: WorkspaceGuiBinding, session: HumanAuthorizationSession, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const authority = await this.workspaces.readGuiControlWaitAuthority?.(binding.workspaceId, session.userId, binding.parentRunId);
    if (!authority?.machine || authority.run.generation !== binding.generation || authority.machine.userId !== session.userId
      || authority.run.id !== binding.workspaceId || authority.run.parentRunId !== binding.parentRunId) {
      throw new WorkspaceGuiHumanAccessError('workspace_gui_binding_stale');
    }
    await this.sessions.requireActive(session);
    signal.throwIfAborted();
  }

  async performance(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView, signal?: AbortSignal) {
    const actor = await this.actor(workspaceId, session, view, signal);
    await this.controls.inspect(actor.binding, signal, actor.session);
    const sample = await this.workspaceSample(actor.computerId, actor.binding, signal);
    // The machine sample can arrive after the owner's session or workspace generation changed.
    await this.controls.requireHumanReadAuthority(actor.binding, actor.session, signal);

    return {
      ...(sample?.hoverGesture && sample.orderedPointer && { hoverGesture: true }), ...(sample?.orderedPointer && { orderedPointer: true }), ...(sample?.interactiveDrag && { interactiveDrag: true }), supports60: actor.desktopMaxFps === 60 && sample?.supports60 === true,
      usage: sample ? {
        observedAt: sample.observedAt, cpuMillis: sample.cpuMillis, cpuLimitMillis: sample.cpuLimitMillis,
        memoryBytes: sample.memoryBytes, memoryLimitBytes: sample.memoryLimitBytes
      } : null
    };
  }

  private async workspaceSample(computerId: string, binding: WorkspaceGuiBinding, signal?: AbortSignal) {
    const samples = await this.samples?.(computerId, binding.userId);
    signal?.throwIfAborted();
    const now = Date.now();
    return samples?.find(s => s.workspaceId === binding.workspaceId && s.generation === binding.generation &&
      s.observedAt <= now + 2000 && s.observedAt >= now - 35_000);
  }

  async control(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView,
    expectedRevision: number | null, target: 'human' | 'run', signal?: AbortSignal): Promise<WorkspaceGuiHumanState> {
    const actor = await this.actor(workspaceId, session, view, signal);
    const current = await this.controls.inspect(actor.binding, signal, actor.session);
    const next = target === 'human' ? { kind: 'human' as const, sessionId: actor.controllerId }
      : { kind: 'run' as const, runId: actor.binding.parentRunId };
    if ((current?.revision ?? null) !== expectedRevision || !current && target !== 'human') {
      throw new WorkspaceGuiControlError('control_conflict');
    }
    if (actor.trackActivities && target === 'human' && (!current || !sameGuiController(current.controller, next))) {
      if (current?.pendingInput) throw new WorkspaceGuiControlError('input_unresolved');
      await this.dispatcher.requireSettledExecutor(actor.binding, signal);
      await this.controls.reconcileActivity(actor.binding, actor.session, signal);
    }
    if (!current) {
      const control = await this.controls.claim(actor.binding, next, signal, actor.session);
      return { binding: actor.binding, controllerId: actor.controllerId, control };
    }
    const control = sameGuiController(current.controller, next) ? current
      : await this.controls.handoff(actor.binding, current.revision, next, signal, actor.session);
    await this.sessions.requireActive(actor.session);

    return { binding: actor.binding, controllerId: actor.controllerId, control };
  }

  async input(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView,
    expectedRevision: number, input: WorkspaceGuiHumanInput, signal?: AbortSignal, expectedEpoch?: number, onDeliveryStarted?: (forward: ContinueDesktopPointer) => void): Promise<ReconciledGuiInput> {
    input = { ...input, payload: structuredClone(input.payload) };
    const actor = await this.actor(workspaceId, session, view, signal);
    if (input.action === 'gui_drag' && (input.payload as { interactive?: boolean } | null)?.interactive) {
      const caps = await this.workspaceSample(actor.computerId, actor.binding, signal);
      const edges = (input.payload as { buttonEdges?: unknown[] }).buttonEdges;
      if (!caps?.interactiveDrag || (edges && !caps.orderedPointer) || (edges?.length === 0 && !caps.hoverGesture)) {
        throw new WorkspaceGuiHumanAccessError('workspace_gui_unavailable');
      }
    }
    // A continuation carries routing identity only. Every sample goes through the
    // actual runner socket's live session, machine, Run, epoch and original-hold gate.
    // A new gesture has a durable guest claim to open. Progress takes the shorter,
    // ephemeral route and can reach the guest before that claim. Give just the original
    // a head start; settled gestures never wait here. The guest still decides acceptance.
    let dispatchStarted = 0;
    const forward: ContinueDesktopPointer = async sample => {
      signal?.throwIfAborted();
      if (input.action !== 'gui_drag' || sample.operationId !== input.operationId || sample.epoch !== expectedEpoch
        || actor.session.accessExpiresAt <= Date.now()) return { accepted: false };
      const remaining = 45 - (performance.now() - dispatchStarted);
      if (remaining > 0) await delay(remaining, undefined, { signal });
      return this.dispatcher.dragSample(actor.binding, actor.controllerId, actor.session, actor.viewId, sample, signal);
    };

    return this.dispatcher.dispatchForHuman(actor.binding, actor.controllerId, expectedRevision,
      { ...input, timeoutMs: 15_000, abortSignal: signal }, actor.session, actor.viewId, expectedEpoch,
      onDeliveryStarted ? () => {
        dispatchStarted = performance.now();
        onDeliveryStarted(forward);
      } : undefined);
  }

  async result(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView,
    epoch: number, input: WorkspaceGuiHumanInput, signal?: AbortSignal, cancelIfUndelivered = false, admissionRevision?: number): Promise<WorkspaceCommandResponse | null> {
    input = { ...input, payload: structuredClone(input.payload) };
    const actor = await this.actor(workspaceId, session, view, signal);
    return this.dispatcher.recoverForHuman(actor.binding, actor.controllerId, epoch,
      { ...input, timeoutMs: 5_000, abortSignal: signal }, actor.session, cancelIfUndelivered ? actor.viewId : undefined, admissionRevision);
  }

  async dragSample(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView,
    sample: DesktopPointerSample, signal?: AbortSignal) {
    const actor = await this.actor(workspaceId, session, view, signal);
    await this.controls.requireHeldPointer(actor.binding, actor.controllerId, sample.epoch, sample.operationId, actor.session, signal);
    return this.dispatcher.dragSample(actor.binding, actor.controllerId, actor.session, view.viewId, sample, signal);
  }

  async screenshot(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView,
    operationId: string, signal?: AbortSignal): Promise<WorkspaceCommandResponse> {
    const actor = await this.actor(workspaceId, session, view, signal);
    return this.dispatcher.observeForHuman(actor.binding, actor.controllerId, operationId,
      { action: 'gui_screenshot', payload: {}, timeoutMs: 15_000, abortSignal: signal }, actor.session, actor.viewId);
  }

  /** A newly authenticated owner may resolve a revoked session's hold only from its stored original receipt. */
  async pendingResult(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView,
    expectedRevision: number, signal?: AbortSignal, cancelIfUndelivered = false): Promise<WorkspaceCommandResponse> {
    const actor = await this.actor(workspaceId, session, view, signal);
    const control = await this.controls.inspect(actor.binding, signal, actor.session);
    if (!control || control.revision !== expectedRevision) throw new WorkspaceGuiControlError('control_conflict');
    const settled = cancelIfUndelivered
      ? await this.dispatcher.recoverStoredHumanInput(control, actor.session, actor.viewId, signal)
      : await this.controls.reconcileWithReceipt(actor.binding, expectedRevision, signal, actor.session);

    return settled.receipt.response;
  }

  private async actor(workspaceId: string, session: HumanAuthorizationSession, view: WorkspaceGuiHumanView, signal?: AbortSignal) {
    signal?.throwIfAborted();
    session = { ...session };
    view = { ...view };
    await this.sessions.requireActive(session);
    const workspace = await this.workspaces.inspectOwnedRun?.(workspaceId, session.userId)
      .catch(() => { throw new WorkspaceGuiHumanAccessError('workspace_not_found'); });
    assertOwnedGuiWorkspace(workspace, workspaceId, session.userId);
    const profile = this.requirePrivateGuiPlacement(workspace);
    if (workspace.generation !== view.generation || workspace.parentRunId !== view.parentRunId) {
      throw new WorkspaceGuiHumanAccessError('workspace_gui_binding_stale');
    }
    const binding: WorkspaceGuiBinding = {
      workspaceId: workspace.id, userId: session.userId,
      parentRunId: workspace.parentRunId, generation: workspace.generation
    };
    const controllerId = workspaceGuiHumanControllerId(session, binding, view.viewId);
    signal?.throwIfAborted();

    return {
      binding, controllerId, session, computerId: workspace.computerId!, profileId: profile.id,
      desktopMaxFps: profile.machine?.desktopMaxFps, viewId: view.viewId, trackActivities: profile.machine?.guiActivityVersion === 1
    };
  }

  private requirePrivateGuiPlacement(workspace: WorkspaceRun) {
    const unavailable = () => new WorkspaceGuiHumanAccessError('workspace_gui_unavailable');
    if (!workspace.computerId || !workspace.placement || workspace.vncHostPort != null
      || workspace.runnerProvider !== workspace.placement.provider) throw unavailable();
    let profile: ReturnType<WorkspaceExecutionProfiles['resolvePlacement']>;
    try { profile = this.profiles.resolvePlacement(workspace.placement); }
    catch { throw unavailable(); }
    if (!profile.enabled || profile.provider !== 'docker' || profile.capabilities.gui !== true
      || profile.capabilities.isolation !== 'dedicated-machine' || profile.capabilities.storageKind !== 'machine-ext4'
      || profile.machine?.guiProfile !== 'gui-v1') throw unavailable();

    return profile;
  }
}

function assertOwnedGuiWorkspace(workspace: WorkspaceRun | undefined, workspaceId: string, userId: string):
  asserts workspace is WorkspaceRun & { parentRunId: string; generation: number } {
  if (!workspace?.durable || workspace.id !== workspaceId || workspace.userId !== userId || !workspace.parentRunId
    || !Number.isSafeInteger(workspace.generation) || workspace.generation! < 1) {
    throw new WorkspaceGuiHumanAccessError('workspace_not_found');
  }
  if (workspace.gui !== true) throw new WorkspaceGuiHumanAccessError('workspace_gui_unavailable');
}
