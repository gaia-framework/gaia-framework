import type { WorkspaceExecutionPlacement, WorkspaceExecutionProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

export interface WorkspaceExecutionProfiles {
  resolveAdmission(profileId?: string): WorkspaceExecutionProfile;
  resolvePlacement(placement: WorkspaceExecutionPlacement): WorkspaceExecutionProfile;
  list(): readonly WorkspaceExecutionProfile[];
}
