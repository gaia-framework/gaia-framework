import { createHash } from 'node:crypto';
import type { HumanAuthorizationSession } from '../../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { WorkspaceGuiBinding } from '../../../domain/models/WorkspaceGuiControl.js';

/** Preserve the owner/session/view scoped identity used by the human GUI application service. */
export function workspaceGuiHumanControllerId(session: HumanAuthorizationSession, binding: WorkspaceGuiBinding, viewId: string): string {
  return createHash('sha256').update(JSON.stringify(['workspace-gui-human', session.userId,
    session.sessionId, binding.workspaceId, binding.generation, viewId])).digest('hex');
}
