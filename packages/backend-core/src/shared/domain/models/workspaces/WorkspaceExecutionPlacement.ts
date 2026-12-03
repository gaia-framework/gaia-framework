import type { WorkspaceRunnerProvider } from './WorkspaceRun.js';

export interface WorkspaceProviderCapabilities {
  gui: boolean;
  durableStorage: boolean;
  symbolicLinks: boolean;
  storageKind: 'docker-volume' | 'machine-ext4' | 'kubernetes-pvc';
  isolation: 'host-container' | 'dedicated-machine' | 'pod';
  architecture?: 'linux/amd64' | 'linux/arm64';
}

/** Operator policy for Docker on a separately managed machine, not a new Docker daemon default. */
export interface WorkspaceMachineProfile {
  architecture: 'linux/amd64' | 'linux/arm64';
  supervisorImage: string;
  workloadImage: string;
  cpuMillis: number;
  memoryBytes: number;
  /** Private guest-local GUI policy; native capacity registration remains unsupported. */
  guiProfile?: 'gui-v1';
  /** Operator-approved executor with durable effects and managed private clone support. */
  guiActivityVersion?: 1;
  desktopMaxFps?: 60;
}

/** Immutable routing identity, saved independently of the installation default. */
export interface WorkspaceExecutionPlacement {
  profileId: string;
  profileRevision: string;
  provider: WorkspaceRunnerProvider;
}

/** Scheduling limits can be adjusted while a retained workspace keeps its placement. */
export interface WorkspacePoolLimits {
  maxActive: number | null;
  maxActivePerOwner: number | null;
  maxQueued: number;
  maxQueuedPerOwner: number;
}

/** Operator-owned execution namespace and immutable pod configuration. */
export interface WorkspaceKubernetesProfile {
  apiServer: string;
  namespace: string;
  caFile: string;
  tokenFile: string;
  storageClassName: string;
  storageSizeGiB: number;
  accessMode: 'ReadWriteOnce' | 'ReadWriteOncePod';
  architecture?: 'linux/amd64' | 'linux/arm64';
  supervisorImage: string;
  workloadImage: string;
  workloadSeccompProfile: string;
  maxShellOutputBytes?: number;
  cpuMillis: number;
  memoryBytes: number;
  admission?: Readonly<WorkspacePoolLimits>;
  runtimeClassName?: string;
  sandbox?: Readonly<{
    supervisorPolicySha256: string;
    workloadPolicySha256: string;
    maxProcesses: number;
  }>;
  nodeSelector?: Readonly<Record<string, string>>;
  imagePullSecretName?: string;
  callbackCaConfigMap?: string;
}

/** A Kata pod has a separate Linux kernel. Host-side seccomp and PID limits alone do not constrain its workload. */
export function kubernetesSandboxConfigurationError(profile: WorkspaceKubernetesProfile): string | undefined {
  if (profile.runtimeClassName === 'kata-vm-isolation-v2') return 'The preview Kata runtime has not been qualified';
  if (profile.runtimeClassName !== 'kata-vm-isolation') {
    return profile.sandbox ? 'In-guest policies require the kata-vm-isolation runtime class' : undefined;
  }

  const sandbox = profile.sandbox;
  if (!sandbox) return 'The Kata runtime requires signed in-guest policies and a process limit';
  if ((profile.architecture ?? 'linux/amd64') !== 'linux/amd64' || profile.supervisorImage !== profile.workloadImage) {
    return 'The Kata profile requires one approved linux/amd64 image for both roles';
  }

  const hash = /^[0-9a-f]{64}$/;
  if (!hash.test(sandbox.supervisorPolicySha256) || !hash.test(sandbox.workloadPolicySha256) ||
    sandbox.supervisorPolicySha256 === sandbox.workloadPolicySha256) return 'The two sandbox policies need distinct SHA-256 digests';
  if (!Number.isSafeInteger(sandbox.maxProcesses) || sandbox.maxProcesses < 64 || sandbox.maxProcesses > 512) {
    return 'The in-guest process limit must be between 64 and 512';
  }
  return undefined;
}

/** Legacy rows retain their recorded adapter even before placement backfill. */
export type WorkspaceProviderSelection = WorkspaceExecutionPlacement | { provider: WorkspaceRunnerProvider };

export interface WorkspaceExecutionProfile {
  personalOffer?: import('./Computer.js').PersonalComputerOffer;
  id: string;
  revision: string;
  provider: WorkspaceRunnerProvider;
  enabled: boolean;
  capabilities: WorkspaceProviderCapabilities;
  machine?: Readonly<WorkspaceMachineProfile>;
  kubernetes?: Readonly<WorkspaceKubernetesProfile>;
  hosted?: { readonly provider: 'azure-vm'; readonly location: string };
}
