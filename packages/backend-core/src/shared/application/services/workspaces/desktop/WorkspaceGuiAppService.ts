import type { RoutedWorkspaceExpectation } from '../../routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceGuiAction, WorkspaceGuiInputAction, WorkspaceGuiObservationAction } from '../../../../domain/models/workspaces/WorkspaceGuiAction.js';
import type { WorkspaceCommandResponse } from '../../../../utils/workspaceCommandResult.js';
import type { WorkspaceGuiWaitAuthority } from './WorkspaceGuiWaitAuthority.js';

export interface WorkspaceGuiRunCommand<TAction extends WorkspaceGuiAction = WorkspaceGuiAction> {
  readonly providerToolCallId: string;
  readonly action: TAction;
  readonly payload: unknown;
  readonly timeoutMs: number;
  readonly abortSignal?: AbortSignal;
}

/** Observation only. A returned epoch is never authority to dispatch a later GUI input. */
export type WorkspaceGuiRunControlWaitResult =
  | { readonly status: 'run_control'; readonly generation: number; readonly epoch: number; readonly revision: number }
  | { readonly status: 'timed_out' };

/** Core consumes this public application contract; controller invariants stay in workspaces. */
export interface WorkspaceGuiAppService {
  /** Wait for an explicit human-to-Run handoff; no guest command or controller change is issued. */
  waitForRunControl?(binding: RoutedWorkspaceExpectation, timeoutMs: number, signal?: AbortSignal, initialAuthority?: WorkspaceGuiWaitAuthority): Promise<WorkspaceGuiRunControlWaitResult>;
  dispatchForRun(binding: RoutedWorkspaceExpectation, input: WorkspaceGuiRunCommand<WorkspaceGuiInputAction>): Promise<WorkspaceCommandResponse>;
  observeForRun(binding: RoutedWorkspaceExpectation, input: WorkspaceGuiRunCommand<WorkspaceGuiObservationAction>): Promise<WorkspaceCommandResponse>;
  /** Original receipt read only; never claims control, hands off, or dispatches an input. */
  recoverForRun(binding: RoutedWorkspaceExpectation, input: WorkspaceGuiRunCommand): Promise<WorkspaceCommandResponse | null>;
}
