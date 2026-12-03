import type { WorkspaceExecutionPlacement } from './WorkspaceExecutionPlacement.js';

export type ComputerStatus = 'ready' | 'starting' | 'stopped' | 'stopping' | 'draining' | 'deleting' | 'recovery_required' | 'deleted';
export type ComputerLifecycleAction = 'start' | 'drain' | 'stop' | 'delete';

export const hostedDataDiskSkus = ['StandardSSD_LRS', 'Premium_LRS'] as const;
export interface HostedDataDisk {
  sizeGiB: number;
  sku: typeof hostedDataDiskSkus[number];
}

export interface ComputerResources {
  dataDisk?: HostedDataDisk;
  workspaceStorageGiB?: number;
  workspaceCpuMillis: number;
  workspaceMemoryBytes: number;
  vmSize?: string;
  hardware?: { vcpus: number; memoryGiB: number };
}

export function computerOperationStatus(action: ComputerLifecycleAction, stage: 'pending' | 'succeeded'): ComputerStatus {
  switch (action) {
    case 'start': return stage === 'pending' ? 'starting' : 'ready';
    case 'stop': return stage === 'pending' ? 'stopping' : 'stopped';
    case 'delete': return stage === 'pending' ? 'deleting' : 'deleted';
    default: return 'draining';
  }
}

export interface Computer {
  resources?: ComputerResources;
  id: string;
  userId: string;
  name: string;
  placement: WorkspaceExecutionPlacement;
  status: ComputerStatus;
  executionAvailability?: 'recovery_required';
  executionUnavailableReason?: 'offline' | 'revoked' | 'recovery_required';
  hosted?: { provider: 'azure-vm'; location: string };
  hostedCapacityLimit?: 'provisioned_computers' | 'active_vms' | 'retained_storage';
  revision: number;
  assignmentGeneration: number;
  defaultProfileId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PersonalComputerOffer {
  resources?: ComputerResources;
  id: string;
  location: string;
  name: string;
  costEstimate?: string;
  primary: boolean;
}

export interface ComputerPage {
  executionProfiles?: string[];
  workspacePools?: { id: string; resources: ComputerResources }[];
  defaultComputerId?: string;
  conversationComputerId?: string;
  personalProfiles?: PersonalComputerOffer[];
  computers: Computer[];
  personalProfile?: { id: string; location: string };
  nextCursor?: string;
}

export interface ComputerPageOptions {
  conversationId?: string;
  cursor?: string;
  limit?: number;
}

export interface ComputerOperation {
  id: string;
  computerId: string;
  userId: string;
  action: ComputerLifecycleAction;
  requestDigest: string;
  status: 'pending' | 'succeeded' | 'failed';
  expectedRevision: number;
  createdAt: Date;
  updatedAt: Date;
}
