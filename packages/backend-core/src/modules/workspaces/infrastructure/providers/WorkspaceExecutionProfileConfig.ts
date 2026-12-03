import { createHash } from 'node:crypto';
import type { ConfigService } from '@gaia-framework/config';
import type { WorkspaceExecutionProfile, WorkspaceKubernetesProfile, WorkspaceMachineProfile, WorkspaceProviderCapabilities } from '../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import { parseWorkspaceRunnerProvider, type WorkspaceRunnerProvider } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { WorkspaceExecutionProfileRegistry } from '../../domain/policies/WorkspaceExecutionProfileRegistry.js';
import { WorkspaceMachineProfileSchema } from '../../../../config/WorkspaceMachinesConfig.js';
import { WorkspaceKubernetesProfileSchema } from '../../../../config/WorkspaceKubernetesConfig.js';
import { AzureHostedComputersSchema, hostedSizePolicies, type AzureHostedComputersConfig } from '../../../../config/AzureHostedComputersConfig.js';

export interface WorkspaceProfileConfiguration {
  provider: WorkspaceRunnerProvider;
  enabled?: boolean;
  machine?: WorkspaceMachineProfile;
  kubernetes?: WorkspaceKubernetesProfile;
}

export function createWorkspaceExecutionProfiles(config: ConfigService): WorkspaceExecutionProfileRegistry {
  const legacy = parseWorkspaceRunnerProvider(config.getOptionalString('workspace-executor.provider') ?? 'docker');
  const configured = config.getOptional<Record<string, WorkspaceProfileConfiguration>>('workspace-execution.profiles');
  if (configured && Object.keys(configured).some(id => id.startsWith('legacy-'))) throw new Error('Legacy workspace profile identities are reserved');
  const definitions: Record<string, WorkspaceProfileConfiguration> = {
    'legacy-docker': { provider: 'docker', enabled: !configured && legacy === 'docker' },
    ...configured,
  };
  const hosted = AzureHostedComputersSchema.optional().parse(config.getOptional('workspace-execution.hostedAzure'));
  const sizes = new Map((hosted ? hostedSizePolicies(hosted) : []).map(size => [size.profileId, size]));
  const profiles = Object.entries(definitions).map(([id, definition]) => createProfile(id, definition, sizes.get(id), id === hosted?.profileId));
  const defaultId = config.getOptionalString('workspace-execution.defaultProfile') ?? `legacy-${legacy}`;
  if ([...sizes.keys()].some(id => defaultId === id || !profiles.some(profile => profile.id === id && profile.enabled && profile.machine?.architecture === 'linux/amd64'))) {
    throw new Error('Hosted Computers require a separate enabled amd64 machine execution profile');
  }

  return new WorkspaceExecutionProfileRegistry(profiles, defaultId);
}

function createProfile(id: string, definition: WorkspaceProfileConfiguration, hosted?: AzureHostedComputersConfig, primary = false): WorkspaceExecutionProfile {
  const provider = parseWorkspaceRunnerProvider(definition.provider);
  const machine = definition.machine ? WorkspaceMachineProfileSchema.parse(definition.machine) : undefined;
  const kubernetes = definition.kubernetes ? WorkspaceKubernetesProfileSchema.parse(definition.kubernetes) : undefined;
  if ((provider === 'kubernetes') !== Boolean(kubernetes)) throw new Error('Kubernetes profile policy is required only for Kubernetes execution');
  if (machine && provider !== 'docker') throw new Error('Machine profiles require the Docker engine');
  const capabilities = profileCapabilities(machine, kubernetes);
  // Keep the legacy canonical bytes exactly unchanged when machine policy is absent.
  const placement = hosted && { provider: 'azure-vm' as const, location: hosted.location, subscriptionId: hosted.subscriptionId,
    resourceGroup: hosted.resourceGroup, subnetId: hosted.subnetId, securityGroupId: hosted.securityGroupId, vmSize: hosted.vmSize,
    imageVersionId: hosted.imageVersionId, dataDiskGiB: hosted.dataDiskGiB, guestReleaseSha256: hosted.guestReleaseSha256,
    tenantId: hosted.tenantId, guestAudience: hosted.guestAudience,
    // Existing hosted revisions implicitly used Standard SSD.
    ...(hosted.dataDiskSku !== 'StandardSSD_LRS' && { dataDiskSku: hosted.dataDiskSku }) };
  // Admission limits apply to future starts. Editing them preserves retained workspaces and active grants.
  const policy = { provider, capabilities, ...(machine ? { machine } : {}),
    ...(kubernetes ? { kubernetes: { ...kubernetes, admission: undefined } } : {}), ...(placement ? { hosted: placement } : {}) };
  const revision = createHash('sha256').update(JSON.stringify(policy)).digest('hex');

  return { id, provider, revision, enabled: definition.enabled ?? true, capabilities,
    ...(kubernetes ? { kubernetes } : {}),
    ...(machine ? { machine } : {}), ...(hosted ? { hosted: { provider: 'azure-vm', location: hosted.location } as const,
      personalOffer: { id, location: hosted.location, name: hosted.displayName ?? 'My Computer', costEstimate: hosted.costEstimate, primary,
        resources: machine && { workspaceCpuMillis: machine.cpuMillis, workspaceMemoryBytes: machine.memoryBytes,
          vmSize: hosted.vmSize, hardware: hosted.hardware, dataDisk: { sizeGiB: hosted.dataDiskGiB, sku: hosted.dataDiskSku } } } } : {}) };
}

function profileCapabilities(machine?: WorkspaceMachineProfile, kubernetes?: WorkspaceKubernetesProfile): WorkspaceProviderCapabilities {
  if (kubernetes) return { gui: false, durableStorage: true, symbolicLinks: true, storageKind: 'kubernetes-pvc', isolation: 'pod',
    architecture: kubernetes.architecture };
  if (machine) return { gui: machine.guiProfile === 'gui-v1', durableStorage: true, symbolicLinks: true, storageKind: 'machine-ext4',
    isolation: 'dedicated-machine', architecture: machine.architecture };
  return { gui: true, durableStorage: true, symbolicLinks: true,
    storageKind: 'docker-volume',
    isolation: 'host-container' };
}
