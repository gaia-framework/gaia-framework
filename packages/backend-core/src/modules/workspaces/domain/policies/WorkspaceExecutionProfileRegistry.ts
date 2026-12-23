import type { WorkspaceRun } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceExecutionPlacement, WorkspaceExecutionProfile } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceExecutionProfiles } from '../ports/providers/WorkspaceExecutionProfiles.js';
import { WorkspaceProfileError } from '../errors/WorkspaceProfileError.js';
import { isBuiltInDocker, legacyDockerPlacement, localDockerProfile } from './LocalDockerProfile.js';

/** Resolve the immutable persisted placement, independent of caller-provided workspace metadata. */
export function usesWorkspaceGuiActivities(
  run: Pick<WorkspaceRun, 'placement' | 'computerId'>,
  profiles: Pick<WorkspaceExecutionProfiles, 'resolvePlacement'>,
): boolean {
  if (!run.placement) {
    if (run.computerId) throw new WorkspaceProfileError('workspace_profile_unavailable', 'Computer placement is required');
    return false;
  }
  const profile = profiles.resolvePlacement(run.placement);
  if (profile.machine?.guiActivityVersion !== 1) return false;
  if (!run.computerId || !profile.enabled || profile.provider !== 'docker' || profile.machine.guiProfile !== 'gui-v1') {
    throw new WorkspaceProfileError('workspace_profile_unavailable', 'Approved private GUI placement is unavailable');
  }

  return true;
}

function recordPoolLimits(poolLimits: Map<string, string>, pool: WorkspaceExecutionProfile['kubernetes']): void {
  if (!pool?.admission) return;
  const identity = new URL(pool.apiServer).origin + '/' + pool.namespace;
  const limits = JSON.stringify(pool.admission);
  if (poolLimits.has(identity) && poolLimits.get(identity) !== limits) {
    throw new WorkspaceProfileError('workspace_profile_invalid', 'Profiles sharing an execution namespace require matching admission limits');
  }
  poolLimits.set(identity, limits);
}

export class WorkspaceExecutionProfileRegistry implements WorkspaceExecutionProfiles {
  private readonly profiles = new Map<string, WorkspaceExecutionProfile>();
  private readonly builtInDocker?: WorkspaceExecutionProfile;

  constructor(profiles: readonly WorkspaceExecutionProfile[], private readonly defaultProfileId: string,
    standaloneDocker?: 'active' | 'recovery') {
    if (standaloneDocker) this.builtInDocker = Object.freeze({ ...localDockerProfile, enabled: standaloneDocker === 'active' });
    const poolLimits = new Map<string, string>();
    const definitions = this.builtInDocker?.enabled ? [...profiles, this.builtInDocker] : profiles;
    for (const profile of definitions) {
      if (!/^[a-z][a-z0-9-]{0,62}$/.test(profile.id) || this.profiles.has(profile.id)) {
        throw new WorkspaceProfileError('workspace_profile_invalid', 'Workspace profile identity is invalid or duplicated');
      }
      const pool = profile.kubernetes;
      recordPoolLimits(poolLimits, pool);

      const saved = {
        ...profile,
        capabilities: Object.freeze({ ...profile.capabilities }),
        ...(pool && {
          kubernetes: Object.freeze({
            ...pool,
            ...(pool.admission && { admission: Object.freeze({ ...pool.admission }) }),
            ...(pool.sandbox && { sandbox: Object.freeze({ ...pool.sandbox }) }),
            ...(pool.nodeSelector && { nodeSelector: Object.freeze({ ...pool.nodeSelector }) }),
          }),
        }),
        ...(profile.machine ? { machine: Object.freeze({ ...profile.machine }) } : {}),
        ...(profile.hosted ? { hosted: Object.freeze({ ...profile.hosted }) } : {}),
      };
      this.profiles.set(profile.id, Object.freeze(saved));
    }
    this.resolveAdmission(defaultProfileId);
  }

  resolveAdmission(profileId = this.defaultProfileId): WorkspaceExecutionProfile {
    const profile = this.builtInDocker && profileId === legacyDockerPlacement.profileId ? this.builtInDocker : this.require(profileId);
    if (!profile.enabled) throw new WorkspaceProfileError('workspace_profile_disabled', 'Workspace profile is disabled for new execution');
    return profile;
  }

  resolvePlacement(placement: WorkspaceExecutionPlacement): WorkspaceExecutionProfile {
    // Disabled placements retain recovery access even when a new custom profile uses this ID.
    if (this.builtInDocker && isBuiltInDocker(placement)) return this.builtInDocker;
    const profile = this.require(placement.profileId);
    if (placement.provider !== profile.provider || placement.profileRevision !== profile.revision) {
      throw new WorkspaceProfileError('workspace_profile_changed', 'Persisted workspace profile changed; restore its configuration before recovery');
    }
    return profile;
  }

  list(): readonly WorkspaceExecutionProfile[] {
    return [...this.profiles.values()];
  }

  private require(id: string): WorkspaceExecutionProfile {
    const profile = this.profiles.get(id);
    if (!profile) throw new WorkspaceProfileError('workspace_profile_unavailable', 'Workspace profile is unavailable');
    return profile;
  }
}
