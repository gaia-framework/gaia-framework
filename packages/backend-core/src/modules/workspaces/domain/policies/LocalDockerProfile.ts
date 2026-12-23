import { createHash } from 'node:crypto';
import type { WorkspaceExecutionPlacement, WorkspaceExecutionProfile, WorkspaceProviderCapabilities } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

export const localDockerCapabilities: WorkspaceProviderCapabilities = Object.freeze({
  gui: true, durableStorage: true, symbolicLinks: true, storageKind: 'docker-volume', isolation: 'host-container',
});

// The original revision was shared by all standalone Docker profiles. Give the built-in
// profile its own revision so an operator-defined "local-docker" can never take its place.
const policy = { provider: 'docker' as const, capabilities: localDockerCapabilities };
export const localDockerProfile: WorkspaceExecutionProfile = Object.freeze({
  ...policy, id: 'local-docker', enabled: true,
  revision: createHash('sha256').update(JSON.stringify({ ...policy, builtIn: 'local-docker' })).digest('hex'),
});
export const legacyDockerPlacement: WorkspaceExecutionPlacement = Object.freeze({
  provider: 'docker', profileId: 'legacy-docker',
  profileRevision: createHash('sha256').update(JSON.stringify(policy)).digest('hex'),
});

/** Older clients indicate GUI capability through the image alias. Newer callers can pass a digest. */
export function localDockerGuiRequested(args: { requiresGui?: boolean; runnerImage: string }): boolean {
  return args.requiresGui === true || args.runnerImage.includes('gui');
}

export function isBuiltInDocker(placement: WorkspaceExecutionPlacement): boolean {
  return placement.provider === 'docker' && (
    (placement.profileId === legacyDockerPlacement.profileId && placement.profileRevision === legacyDockerPlacement.profileRevision)
    || (placement.profileId === localDockerProfile.id && placement.profileRevision === localDockerProfile.revision));
}

export function matchesRequestedProfile(placement: WorkspaceExecutionPlacement, requested: string): boolean {
  return requested === placement.profileId
    || (isBuiltInDocker(placement) && (requested === legacyDockerPlacement.profileId || requested === localDockerProfile.id));
}
