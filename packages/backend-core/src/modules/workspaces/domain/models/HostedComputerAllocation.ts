import { createHash } from 'node:crypto';
import type { HostedDataDisk } from '../../../../shared/domain/models/workspaces/Computer.js';

export function hostedStartId(computerId: string, revision: number): string {
  const digest = createHash('sha256').update('gaia-hosted-start:' + computerId + ':' + revision).digest('hex');
  return [digest.slice(0, 8), digest.slice(8, 12), '4' + digest.slice(13, 16), '8' + digest.slice(17, 20), digest.slice(20, 32)].join('-');
}

export function computerRequestDigest(userId: string, id: string, action: string): string {
  return createHash('sha256').update(JSON.stringify({ userId, id, action })).digest('hex');
}

/** A held active slot includes an uncertain cloud operation until deallocation is confirmed. */
export type HostedComputerAllocationState = 'preparing' | 'ready' | 'deallocating' | 'deallocated' | 'recovery_required';

export interface HostedComputerLimits {
  maxComputers: number | 'unlimited';
  maxActiveVms: number | 'unlimited';
  maxRetainedGiB: number | 'unlimited';
}

export interface HostedComputerAllocation {
  assignmentId: string;
  computerId: string;
  userId: string;
  profileRevision: string;
  diskGiB: number;
  diskSku: HostedDataDisk['sku'];
  state: HostedComputerAllocationState;
  revision: number;
  diskIdentity?: string | null;
  nicIdentity?: string | null;
  vmIdentity?: string | null;
  principalId?: string | null;
  filesystemUuid: string;
  initializeGrantedAt?: Date | null;
}

export class HostedComputerPending extends Error {}

export interface HostedComputerUsage {
  provisioned: number;
  active: number;
  retainedGiB: number;
}

export type HostedComputerLimit = 'provisioned_computers' | 'active_vms' | 'retained_storage';

export function firstExceededLimit(usage: HostedComputerUsage, limits: HostedComputerLimits,
  newDiskGiB?: number): HostedComputerLimit | undefined {
  if (newDiskGiB !== undefined && limits.maxComputers !== 'unlimited' && usage.provisioned + 1 > limits.maxComputers) return 'provisioned_computers';
  if (newDiskGiB !== undefined && limits.maxRetainedGiB !== 'unlimited' && usage.retainedGiB + newDiskGiB > limits.maxRetainedGiB) return 'retained_storage';
  if (limits.maxActiveVms !== 'unlimited' && usage.active + 1 > limits.maxActiveVms) return 'active_vms';
  return undefined;
}
