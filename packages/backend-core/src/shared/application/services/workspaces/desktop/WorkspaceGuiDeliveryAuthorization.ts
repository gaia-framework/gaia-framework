import type { WorkspaceGuiActivity } from '../../../../domain/models/workspaces/WorkspaceGuiActivity.js';
import type { HumanAuthorizationSession } from '../../authorization/HumanAuthorizationSessionLookup.js';
import type { RoutedWorkspaceExpectation } from '../../routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceGuiAction } from '../../../../domain/models/workspaces/WorkspaceGuiAction.js';

export type WorkspaceGuiDeliveryActor =
  | { readonly version: 1; readonly kind: 'human'; readonly session: HumanAuthorizationSession;
      readonly viewId: string; readonly operationId: string }
  | { readonly version: 1; readonly kind: 'run'; readonly runId: string; readonly providerToolCallId: string };

/** Internal references from verified middleware/Run context, never bearer tokens or guest authority. */
export interface WorkspaceGuiDeliveryRequest {
  readonly binding: RoutedWorkspaceExpectation;
  readonly commandId: string;
  readonly action: WorkspaceGuiAction | 'gui_drag_progress' | 'gui_fence_pending';
  readonly payload: unknown;
  readonly actor: WorkspaceGuiDeliveryActor;
  readonly expectedEpoch?: number;
}
export interface WorkspaceGuiDeliveryAuthorization {
  beginActivity?(binding: RoutedWorkspaceExpectation, activity: WorkspaceGuiActivity): Promise<boolean>;
  settleActivity?(binding: RoutedWorkspaceExpectation, activity: WorkspaceGuiActivity): Promise<void>;
  authorize(request: WorkspaceGuiDeliveryRequest, ownerMode: 'private' | 'legacy'): Promise<void>;
}
