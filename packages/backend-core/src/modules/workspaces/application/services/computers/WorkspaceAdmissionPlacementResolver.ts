import type { ComputerAppService } from '../../../../../shared/application/services/computers/ComputerAppService.js';
import type { RunLifecycleLookup } from '../../../../../shared/application/services/runs/RunLifecycleLookup.js';
import type { WorkspaceRunAppService } from '../../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { Computer } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionPlacement, WorkspaceExecutionProfile } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceRunnerProvider } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { WorkspaceExecutionProfiles } from '../../../domain/ports/providers/WorkspaceExecutionProfiles.js';
import { matchesRequestedProfile } from '../../../domain/policies/LocalDockerProfile.js';
import { WorkspaceCapabilityUnavailableError } from '../../../../../shared/domain/errors/WorkspaceCapabilityUnavailableError.js';

type Admission = Parameters<WorkspaceRunAppService['startRun']>[0];
interface ResolvedAdmission { computer?: Computer; placement?: WorkspaceExecutionPlacement; provider: WorkspaceRunnerProvider }

/** Resolve owner-checked placement once, before either durable or legacy provisioning. */
export class WorkspaceAdmissionPlacementResolver {
  constructor(private readonly profiles?: WorkspaceExecutionProfiles, private readonly computers?: ComputerAppService,
    private readonly lifecycle?: RunLifecycleLookup) {}

  async resolve(args: Admission, configuredProvider: WorkspaceRunnerProvider): Promise<ResolvedAdmission> {
    const computerId = await this.computerId(args);
    if (computerId && !this.computers) throw new Error('Computer execution is unavailable');
    const observed = computerId && this.computers?.resolveForSelection
      ? await this.computers.resolveForSelection(args.userId, computerId) : undefined;
    if (observed && args.profileId && !matchesRequestedProfile(observed.placement, args.profileId)) throw new Error('Cannot override Computer placement');
    if (observed?.hosted) {
      if (!this.computers?.prepareWorkspace) throw new Error('Hosted Computer preparation is unavailable');
      assertProfile(args, this.profileFor(args, observed));
    }
    const computer = observed?.hosted && this.computers?.prepareWorkspace
      ? await this.computers.prepareWorkspace(args.userId, observed.id, args.abortSignal, args.parentRunId)
      : observed ?? await this.computers?.resolveForAdmission(args.userId, computerId, args.profileId);
    const profile = this.profileFor(args, computer);
    assertProfile(args, profile);
    const provider = profile?.provider ?? configuredProvider;
    assertProvider(args, computer, computerId, provider, configuredProvider);
    const placement = computer?.placement ?? (profile ? { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider } : undefined);

    return { computer, placement, provider };
  }

  private profileFor(args: Admission, computer?: Computer): WorkspaceExecutionProfile | undefined {
    return this.profiles?.resolveAdmission(computer?.placement.profileId ?? args.profileId);
  }

  private async computerId(args: Admission): Promise<string | undefined> {
    const selected = args.parentRunId ? await this.lifecycle?.getWorkspaceComputerId?.(args.parentRunId, args.userId) : undefined;
    if (selected && args.computerId && args.computerId !== selected) throw new Error('Workspace Computer cannot override its controlling Run');
    return selected ?? args.computerId;
  }
}

function assertProfile(args: Admission, profile?: WorkspaceExecutionProfile): void {
  if (args.profileId && !profile) throw new Error('Workspace profile selection is unavailable');
  if (profile && !profile.capabilities.gui && requiresGui(args, profile)) {
    throw new WorkspaceCapabilityUnavailableError('gui');
  }
  if (profile?.machine && !args.durable) throw new Error('Machine execution requires a durable workspace');
  if (profile?.kubernetes && !args.durable) throw new Error('Kubernetes execution requires a durable workspace');
}

function requiresGui(args: Admission, profile: WorkspaceExecutionProfile): boolean {
  if (profile.kubernetes) return args.requiresGui === true;
  if (profile.machine) return args.requiresGui ?? args.runnerImage.includes('gui');
  // Keep the legacy capability check conservative even when an older caller
  // supplies conflicting intent. The launcher verifies the actual image label.
  return args.requiresGui === true || args.runnerImage.includes('gui');
}

function assertProvider(args: Admission, computer: Computer | undefined, computerId: string | undefined,
  selected: WorkspaceRunnerProvider, configured: WorkspaceRunnerProvider): void {
  const legacyMismatch = !computer && args.runnerProvider !== selected;
  const defaultMismatch = computer && !computerId && !args.profileId && args.runnerProvider !== configured;
  if (legacyMismatch || defaultMismatch) throw new Error('Workspace runner provider does not match the configured adapter');
}
