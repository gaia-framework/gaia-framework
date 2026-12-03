import type { Transport } from '../transport/Transport';
import { createApiClientError } from './AuthClient';

export type ComputerStatus = 'ready' | 'starting' | 'stopped' | 'stopping' | 'draining' | 'deleting' | 'recovery_required' | 'deleted';
export type ComputerLifecycleAction = 'start' | 'drain' | 'stop' | 'delete';
export interface ComputerPlacement {
  profileId: string;
  profileRevision: string;
  /** Server-reported execution provider. Installations can add new provider identifiers. */
  provider: string;
}
export interface ComputerResources {
  workspaceStorageGiB?: number;
  dataDisk?: { sizeGiB: number; sku: 'StandardSSD_LRS' | 'Premium_LRS' };
  workspaceCpuMillis: number;
  workspaceMemoryBytes: number;
  vmSize?: string;
  hardware?: { vcpus: number; memoryGiB: number };
}

export interface Computer {
  resources?: ComputerResources;
  id: string;
  userId: string;
  name: string;
  placement: ComputerPlacement;
  status: ComputerStatus;
  executionAvailability?: 'recovery_required';
  executionUnavailableReason?: 'offline' | 'revoked' | 'recovery_required';
  hosted?: { provider: 'azure-vm'; location: string };
  hostedCapacityLimit?: 'provisioned_computers' | 'active_vms' | 'retained_storage';
  revision: number;
  assignmentGeneration: number;
  defaultProfileId?: string;
  createdAt: string;
  updatedAt: string;
}
export interface ComputerWorkspace {
  gui?: boolean;
  storageProvisioned?: boolean;
  waitingForCapacitySince?: string;
  recoveryReason?: 'writer_unconfirmed' | 'storage_unavailable';
  id: string;
  computerId?: string;
  conversationId?: string;
  status: 'queued' | 'starting' | 'running' | 'retained' | 'deleting' | 'deleted' | 'completed' | 'failed' | 'cancelled' | 'timeout';
  durable?: boolean;
  placement?: ComputerPlacement;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}
export interface PersonalComputerOffer {
  resources?: ComputerResources;
  id: string;
  name: string;
  location: string;
  costEstimate?: string;
  primary: boolean;
}
export interface ComputerPageOptions { cursor?: string; limit?: number }
export interface ComputerInventoryOptions extends ComputerPageOptions { conversationId?: string }

export interface ComputerInventory {
  computers: Computer[];
  /** Enabled named profiles for Add Computer. Hosted plans are listed in personalProfiles. */
  executionProfiles?: string[];
  nextCursor?: string;
  defaultComputerId?: string;
  conversationComputerId?: string;
  personalProfiles?: PersonalComputerOffer[];
  workspacePools?: { id: string; resources: ComputerResources }[];
  personalProfile?: { id: string; location: string };
}

/** Owner-scoped management. Machine enrollment and host configuration are operator concerns. */
export class ComputersClient {
  constructor(private readonly transport: Transport) {}

  list(options: ComputerInventoryOptions = {}, token?: string): Promise<ComputerInventory> {
    return this.request(`/computers${this.query(options, options.conversationId)}`, { method: 'GET' }, token);
  }

  setPreference(computerId: string | null, conversationId?: string, token?: string): Promise<{ computerId: string | null; conversationId?: string }> {
    return this.request('/computers/preference', { ...this.json({ computerId, conversationId }), method: 'PUT' }, token);
  }

  /** Resolve the caller's personal Computer without starting paid compute. */
  async personal(token?: string): Promise<Computer> {
    const { personalProfile } = await this.list({ limit: 1 }, token);
    if (!personalProfile) throw new Error('Hosted personal Computers are unavailable on this installation');
    return this.create({ name: 'My Computer', profileId: personalProfile.id }, token);
  }

  inspect(id: string, token?: string): Promise<Computer> {
    return this.request(`/computers/${encodeURIComponent(id)}`, { method: 'GET' }, token);
  }

  create(input: { name: string; profileId?: string }, token?: string): Promise<Computer> {
    return this.request('/computers', this.json(input), token);
  }

  workspaces(id: string, options: ComputerPageOptions = {}, token?: string): Promise<{ workspaces: ComputerWorkspace[]; nextCursor?: string }> {
    return this.request(`/computers/${encodeURIComponent(id)}/workspaces${this.query(options)}`, { method: 'GET' }, token);
  }

  /** Retain the operation ID across retries of the same action. A failed ID cannot be reused. */
  operate(id: string, action: ComputerLifecycleAction, operationId: string, token?: string): Promise<Computer | null> {
    return this.request(`/computers/${encodeURIComponent(id)}/operations`, this.json({ action, operationId }), token);
  }

  private async request<T>(path: string, init: RequestInit, token?: string): Promise<T> {
    const response = await this.transport.request(path, init, token);
    if (!response.ok) throw await createApiClientError(response, `Computer request failed: ${response.status}`);
    return response.json() as Promise<T>;
  }

  private json(body: unknown): RequestInit {
    return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  }

  private query(options: ComputerPageOptions, conversationId?: string): string {
    const params = new URLSearchParams();
    if (conversationId) params.set('conversationId', conversationId);
    if (options.cursor !== undefined) params.set('cursor', options.cursor);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const query = params.toString();
    return query ? `?${query}` : '';
  }
}
