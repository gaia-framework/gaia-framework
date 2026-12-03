import { WORKSPACE_GUI_INPUT_ACTIONS } from '../../../../shared/domain/models/workspaces/WorkspaceGuiAction.js';
import type { WorkspaceGuiInputAction } from '../../../../shared/domain/models/workspaces/WorkspaceGuiAction.js';
export { WORKSPACE_GUI_INPUT_ACTIONS };
export type { WorkspaceGuiInputAction };

export interface WorkspaceGuiBinding {
  readonly workspaceId: string;
  readonly userId: string;
  readonly parentRunId: string;
  readonly generation: number;
}

export type WorkspaceGuiController =
  | { readonly kind: 'human'; readonly sessionId: string }
  | { readonly kind: 'run'; readonly runId: string };

/** Only command identity is retained here. The existing executor journal owns execution and results. */
export interface WorkspaceGuiPendingInput {
  readonly commandId: string;
  readonly requestHash: string;
  readonly action: WorkspaceGuiInputAction;
  readonly epoch: number;
}

export interface WorkspaceGuiControl {
  readonly binding: WorkspaceGuiBinding;
  readonly controller: WorkspaceGuiController;
  readonly epoch: number;
  readonly revision: number;
  readonly pendingInput?: WorkspaceGuiPendingInput;
}

export class WorkspaceGuiControlError extends Error {
  constructor(readonly code: 'invalid_control' | 'control_conflict' | 'input_unresolved' | 'receipt_unavailable' | 'authority_unavailable' | 'activity_unresolved' | 'uncontained_activity' | 'activity_history_unavailable') {
    super(`Workspace GUI control refused: ${code}`);
    this.name = 'WorkspaceGuiControlError';
  }
}

export function sameGuiBinding(one: WorkspaceGuiBinding, two: WorkspaceGuiBinding): boolean {
  return one.workspaceId === two.workspaceId && one.userId === two.userId
    && one.parentRunId === two.parentRunId && one.generation === two.generation;
}

export function sameGuiController(one: WorkspaceGuiController, two: WorkspaceGuiController): boolean {
  return one.kind === 'human' ? two.kind === 'human' && one.sessionId === two.sessionId
    : two.kind === 'run' && one.runId === two.runId;
}

export function assertGuiControl(control: WorkspaceGuiControl): void {
  const { binding, controller, pendingInput } = control;
  if (![binding.workspaceId, binding.userId, binding.parentRunId].every(identifier)
    || !positive(binding.generation) || !positive(control.epoch) || !positive(control.revision)) invalid();
  assertGuiController(controller, binding);
  if (pendingInput) assertPendingInput(pendingInput, control.epoch);
}

export function initialGuiControl(binding: WorkspaceGuiBinding, controller: WorkspaceGuiController): WorkspaceGuiControl {
  const result = { binding: { ...binding }, controller: { ...controller }, epoch: 1, revision: 1 };
  assertGuiControl(result);
  return result;
}

export function handoffGuiControl(control: WorkspaceGuiControl, expectedRevision: number,
  nextController: WorkspaceGuiController): WorkspaceGuiControl {
  assertRevision(control, expectedRevision);
  if (control.pendingInput) throw new WorkspaceGuiControlError('input_unresolved');
  assertGuiController(nextController, control.binding);
  if (sameGuiController(control.controller, nextController)) throw new WorkspaceGuiControlError('control_conflict');
  const result = { ...control, controller: { ...nextController }, epoch: increment(control.epoch), revision: increment(control.revision) };
  assertGuiControl(result);

  return result;
}

export function admitGuiInput(control: WorkspaceGuiControl, expectedRevision: number,
  controller: WorkspaceGuiController, pendingInput: WorkspaceGuiPendingInput): WorkspaceGuiControl {
  assertRevision(control, expectedRevision);
  if (!sameGuiController(control.controller, controller)) throw new WorkspaceGuiControlError('control_conflict');
  if (control.pendingInput) throw new WorkspaceGuiControlError('input_unresolved');
  const result = { ...control, revision: increment(control.revision), pendingInput: { ...pendingInput } };
  assertGuiControl(result);
  return result;
}

/** Application code may call this only after its trusted original-journal reader verifies the pending input. */
export function resolveGuiInput(control: WorkspaceGuiControl, expectedRevision: number): WorkspaceGuiControl {
  assertRevision(control, expectedRevision);
  if (!control.pendingInput) throw new WorkspaceGuiControlError('control_conflict');
  const result: WorkspaceGuiControl = { binding: { ...control.binding }, controller: { ...control.controller },
    epoch: control.epoch, revision: increment(control.revision) };
  assertGuiControl(result);
  return result;
}

/** Infrastructure CAS rejects overwriting a held command or changing controller without advancing its epoch. */
export function assertGuiControlTransition(expected: WorkspaceGuiControl, next: WorkspaceGuiControl): void {
  assertGuiControl(expected);
  assertGuiControl(next);
  if (!sameGuiBinding(expected.binding, next.binding) || next.revision !== expected.revision + 1) conflict();
  const sameController = sameGuiController(expected.controller, next.controller);
  if (expected.pendingInput) {
    if (next.pendingInput) conflict();
    assertUnchangedController(expected, next, sameController);
  } else if (next.pendingInput) {
    assertUnchangedController(expected, next, sameController);
  } else if (sameController || next.epoch !== expected.epoch + 1) conflict();
}

function assertPendingInput(input: WorkspaceGuiPendingInput, epoch: number): void {
  if (!digest(input.commandId) || !digest(input.requestHash)
    || !WORKSPACE_GUI_INPUT_ACTIONS.includes(input.action) || input.epoch !== epoch) invalid();
}

function assertUnchangedController(expected: WorkspaceGuiControl, next: WorkspaceGuiControl, sameController: boolean): void {
  if (!sameController || next.epoch !== expected.epoch) conflict();
}

function assertRevision(control: WorkspaceGuiControl, expectedRevision: number): void {
  assertGuiControl(control);
  if (control.revision !== expectedRevision) throw new WorkspaceGuiControlError('control_conflict');
}

function assertGuiController(controller: WorkspaceGuiController, binding: WorkspaceGuiBinding): void {
  if (controller.kind === 'human') { if (!identifier(controller.sessionId)) {
    invalid();
  }
  return; }
  if (controller.kind !== 'run' || controller.runId !== binding.parentRunId) invalid();
}

function positive(value: number): boolean { return Number.isSafeInteger(value) && value > 0; }

function identifier(value: string): boolean { return typeof value === 'string' && value.length > 0 && value.length <= 256; }

function digest(value: string): boolean { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }

function increment(value: number): number {
  const next = value + 1;
  if (!positive(next)) {
  invalid();
}
return next;
}

function invalid(): never { throw new WorkspaceGuiControlError('invalid_control'); }

function conflict(): never { throw new WorkspaceGuiControlError('control_conflict'); }
