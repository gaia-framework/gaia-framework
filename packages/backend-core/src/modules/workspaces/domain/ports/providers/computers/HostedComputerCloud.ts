import type { HostedComputerAllocation } from '../../../models/HostedComputerAllocation.js';

export type HostedCloudObservation =
  | { phase: 'waiting' }
  | { phase: 'disk'; diskIdentity: string }
  | { phase: 'nic'; nicIdentity: string }
  | { phase: 'guest'; vmIdentity: string; principalId: string }
  | { phase: 'deallocated' };

/** One bounded cloud observation or idempotent mutation, retried from the persisted assignment. */
export interface HostedComputerCloud {
  reconcile(allocation: HostedComputerAllocation): Promise<HostedCloudObservation>;
}

export class HostedComputerOwnershipError extends Error {}

export class HostedComputerPlacementRejected extends Error {}
