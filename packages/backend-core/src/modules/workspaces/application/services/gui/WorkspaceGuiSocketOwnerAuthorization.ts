import type { WorkspaceGuiActivity } from '../../../../../shared/domain/models/workspaces/WorkspaceGuiActivity.js';
import type { WorkspaceRunAppService } from '../../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { RunLifecycleLookup } from '../../../../../shared/application/services/runs/RunLifecycleLookup.js';
import { HumanAuthorizationSessionUnavailableError, type HumanAuthorizationSessionLookup } from '../../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { WorkspaceGuiDeliveryAuthorization, WorkspaceGuiDeliveryRequest } from '../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { isWorkspaceGuiInputAction } from '../../../../../shared/domain/models/workspaces/WorkspaceGuiAction.js';
import { copyWorkspaceGuiDelivery } from '../../../../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import { workspaceCommandHash, workspaceCommandId } from '../../../../../shared/utils/workspaceCommandIdentity.js';
import { assertGuiControl, sameGuiBinding, sameGuiController, WorkspaceGuiControlError,
  type WorkspaceGuiController } from '../../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceGuiControlRepository } from '../../../domain/ports/repositories/WorkspaceGuiControlRepository.js';
import { requireWorkspaceGuiParentAuthority, requireWorkspaceGuiRunAuthority } from './WorkspaceGuiRunAuthority.js';
import { workspaceGuiHumanControllerId } from './WorkspaceGuiHumanIdentity.js';

/** Socket-owner send admission. Lazy application dependencies avoid a router/receipt-reader DI cycle. */
export class WorkspaceGuiSocketOwnerAuthorization implements WorkspaceGuiDeliveryAuthorization {
  constructor(private readonly workspaces: () => Pick<WorkspaceRunAppService, 'requireActiveRun'>,
    private readonly runs: RunLifecycleLookup, private readonly controls: WorkspaceGuiControlRepository,
    private readonly sessions: HumanAuthorizationSessionLookup,
    private readonly classifyGuiDelivery: (workspace: WorkspaceRun) => 'private' | 'legacy') {}

  async beginActivity(binding: WorkspaceGuiDeliveryRequest['binding'], activity: WorkspaceGuiActivity): Promise<boolean> {
    if (!this.controls.beginActivity) throw new WorkspaceGuiControlError('authority_unavailable');
    return this.controls.beginActivity(binding, activity);
  }

  async settleActivity(binding: WorkspaceGuiDeliveryRequest['binding'], activity: WorkspaceGuiActivity): Promise<void> {
    if (!this.controls.settleActivity) throw new WorkspaceGuiControlError('authority_unavailable');
    await this.controls.settleActivity(binding, activity);
  }

  async authorize(input: WorkspaceGuiDeliveryRequest, ownerMode: 'private' | 'legacy'): Promise<void> {
    const request = copyWorkspaceGuiDelivery(input);
    if ((ownerMode !== 'private' && ownerMode !== 'legacy') || (ownerMode === 'legacy' && request.actor.kind !== 'run')) {
      throw new WorkspaceGuiControlError('authority_unavailable');
    }
    const controller = this.controller(request);
    if (request.actor.kind === 'human' && request.actor.session.accessExpiresAt <= Date.now()) {
      throw new HumanAuthorizationSessionUnavailableError();
    }
    // requireActiveRun verifies machine access; classification is a synchronous saved-profile/VNC check.
    const current = await requireWorkspaceGuiRunAuthority(this.workspaces(), this.runs, request.binding);
    if (this.classifyGuiDelivery(current) !== ownerMode) throw new WorkspaceGuiControlError('authority_unavailable');
    await this.requireOriginalCommand(request, controller, ownerMode);
    await this.requireSession(request);
    await requireWorkspaceGuiParentAuthority(this.runs, current);
  }

  private async requireSession(request: WorkspaceGuiDeliveryRequest): Promise<void> {
    if (request.actor.kind === 'human') await this.sessions.requireActive({ ...request.actor.session });
  }

  private controller(request: WorkspaceGuiDeliveryRequest): WorkspaceGuiController {
    const { actor, binding } = request;
    if (actor.kind === 'human') {
      if (actor.session.userId !== binding.userId) throw new WorkspaceGuiControlError('authority_unavailable');
      return { kind: 'human', sessionId: workspaceGuiHumanControllerId(actor.session, binding, actor.viewId) };
    }
    if (actor.runId !== binding.parentRunId) throw new WorkspaceGuiControlError('authority_unavailable');
    return { kind: 'run', runId: actor.runId };
  }

  private async requireOriginalCommand(request: WorkspaceGuiDeliveryRequest, controller: WorkspaceGuiController,
    ownerMode: 'private' | 'legacy'): Promise<void> {
    if (request.action === 'gui_fence_pending') {
      const control = await this.controls.find(request.binding);
      const target = request.payload as { commandId: string; action: string; requestHash: string };
      const pending = control?.pendingInput;
      // A newly authenticated owner can settle the old view's input without taking control.
      if (ownerMode !== 'private' || controller.kind !== 'human' || control?.controller.kind !== 'human'
        || !sameGuiBinding(control.binding, request.binding) || !pending || pending.epoch !== request.expectedEpoch
        || pending.commandId !== target.commandId || pending.action !== target.action || pending.requestHash !== target.requestHash
        || request.commandId !== workspaceCommandId(target.commandId, target.requestHash, request.action)) {
        throw new WorkspaceGuiControlError('input_unresolved');
      }
      return;
    }
    if (request.action === 'gui_drag_progress') {
      if (ownerMode !== 'private' || controller.kind !== 'human' || request.actor.kind !== 'human') {
        throw new WorkspaceGuiControlError('authority_unavailable');
      }
      const sample = request.payload as { dragId?: string; sequence?: number } | null;
      const { binding, expectedEpoch } = request;
      const operation = [binding.generation, expectedEpoch, 'human', controller.sessionId, request.actor.operationId].join(':');
      const dragId = workspaceCommandId(binding.workspaceId, operation, 'gui_drag');
      const control = await this.controls.find(binding);
      if (!sample || sample.dragId !== dragId || !Number.isSafeInteger(sample.sequence)
        || request.commandId !== workspaceCommandId(dragId, String(sample.sequence), request.action)
        || !control || !sameGuiBinding(control.binding, binding) || !sameGuiController(control.controller, controller)
        || control.epoch !== expectedEpoch || control.pendingInput?.epoch !== expectedEpoch
        || control.pendingInput?.action !== 'gui_drag' || control.pendingInput.commandId !== dragId) {
        throw new WorkspaceGuiControlError('input_unresolved');
      }
      return;
    }
    if (request.commandId !== commandId(request, controller)) throw new WorkspaceGuiControlError('input_unresolved');
    // Watching never creates a hold, claims control or changes the existing executor journal.
    if (!isWorkspaceGuiInputAction(request.action)) {
      if (ownerMode === 'private' && controller.kind === 'run' && (await this.controls.find(request.binding))?.controller.kind === 'human') {
        throw new WorkspaceGuiControlError('control_conflict');
      }
      return;
    }
    const current = await this.controls.find({ ...request.binding });
    if (!current) throw new WorkspaceGuiControlError('input_unresolved');
    assertGuiControl(current);
    const pending = current.pendingInput;
    if (!sameGuiBinding(current.binding, request.binding) || !sameGuiController(current.controller, controller)
      || current.epoch !== request.expectedEpoch || pending?.epoch !== request.expectedEpoch
      || pending.commandId !== request.commandId || pending.action !== request.action
      || pending.requestHash !== workspaceCommandHash(request.action, request.payload)) {
      throw new WorkspaceGuiControlError('input_unresolved');
    }
  }
}

function commandId(request: WorkspaceGuiDeliveryRequest, controller: WorkspaceGuiController): string {
  const { actor, binding, action } = request;
  if (actor.kind === 'run') return workspaceCommandId(binding.parentRunId, actor.providerToolCallId, action);
  if (controller.kind !== 'human') throw new WorkspaceGuiControlError('authority_unavailable');
  const operation = isWorkspaceGuiInputAction(action)
    ? `${binding.generation}:${request.expectedEpoch}:human:${controller.sessionId}:${actor.operationId}`
    : `${binding.generation}:human-observation:${controller.sessionId}:${actor.operationId}`;

  return workspaceCommandId(binding.workspaceId, operation, action);
}
