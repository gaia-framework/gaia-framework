import type {
  MachineOperation, WorkspaceBinding, WorkspaceConnectionAuthority, ActiveCapacityEnsureOperation,
  ActiveCapacityOperation, ActiveCapacityRetirementOperation,
} from '@gaia-framework/workspace-machine-protocol';
import type { OriginalActiveMachineCapacityGeneration } from './native-capacity/NativeClosedMachineCapacityReconciliation.js';
import type { OriginalActiveWorkspaceRetirement } from '../infrastructure/docker/DockerWorkspaceRuntime.js';

export type EnsureWorkspaceOperation = Extract<MachineOperation, { kind: 'workspace.ensure' }>;
export type WorkspaceLifecycleState = 'provisioning' | 'running' | 'stopped' | 'deleted' | 'outcome_unknown';
export interface ManagedWorkspace {
  binding: WorkspaceBinding;
  spec: EnsureWorkspaceOperation['spec'];
  operationId: string;
  state: WorkspaceLifecycleState;
  updatedAt: string;
}
export interface ManagedWorkspaceStore {
  find(workspaceId: string): Promise<ManagedWorkspace | undefined>;
  list(): Promise<ManagedWorkspace[]>;
  /** Read existing reservations without creating a namespace or treating uncertain state as empty. */
  listExisting(): Promise<ManagedWorkspace[]>;
  /** Pending reconciliation refuses partial records instead of ignoring them. Legacy reads stay unchanged. */
  readForReconciliation?<T>(observe: (workspaces: readonly ManagedWorkspace[]) => Promise<T>): Promise<T>;
  save(workspace: ManagedWorkspace): Promise<void>;
  assertAdmission(binding: WorkspaceBinding): Promise<void>;
  fenceAdmission(binding: WorkspaceBinding, action: 'stop' | 'delete'): Promise<void>;
}
/** A stable observation of the machine-labelled container namespace, never all host writers or free capacity. */
export interface MachineReservationContainerObservation {
  readonly id: string; readonly workspaceId: string; readonly workspaceGeneration: number;
  readonly role: 'supervisor' | 'workload'; readonly imageId: string;
  readonly running: boolean; readonly restarting: boolean; readonly paused: boolean; readonly pid: number;
  readonly nanoCpus: number; readonly memoryBytes: number;
}
export interface MachineReservationInventoryObservation {
  readonly kind: 'machine-labelled-docker-containers'; readonly machineId: string;
  readonly completeHostInventory: false; readonly containers: readonly MachineReservationContainerObservation[];
}
export interface WorkspaceMachineRuntime {
  /** Native-active methods require the genuine private generation; legacy runtimes cannot supply this capability. */
  ensureActive?(workspace: ManagedWorkspace, operation: ActiveCapacityEnsureOperation, generation: OriginalActiveMachineCapacityGeneration,
    authority: WorkspaceConnectionAuthority): Promise<void>;
  observeActive?(workspace: ManagedWorkspace, operation: ActiveCapacityOperation, generation: OriginalActiveMachineCapacityGeneration): Promise<'running' | 'outcome_unknown'>;
  retireActive?(workspace: ManagedWorkspace | undefined, operation: ActiveCapacityRetirementOperation, generation: OriginalActiveMachineCapacityGeneration): Promise<OriginalActiveWorkspaceRetirement>;
  settleActiveRetirement?(retirement: OriginalActiveWorkspaceRetirement, generation: OriginalActiveMachineCapacityGeneration,
    operation: ActiveCapacityRetirementOperation, record: import('../operations/OperationJournal.js').ActiveOperationRecord): Promise<void>;
  /** Optional for legacy runtimes; absence refuses a pending-policy prerequisite, never admits work. */
  observeReservationInventory?(workspaces: readonly ManagedWorkspace[]): Promise<MachineReservationInventoryObservation>;
  verifyReservations(workspaces: ManagedWorkspace[]): Promise<void>;
  /** Must verify the retained mount and image policy without creating resources. */
  preflight(operation: EnsureWorkspaceOperation): Promise<void>;
  /** Observe existing resources only. Absence is never permission to replay provisioning. */
  observe(workspace: ManagedWorkspace): Promise<'running' | 'stopped' | 'outcome_unknown'>;
  ensure(workspace: ManagedWorkspace, authority: WorkspaceConnectionAuthority): Promise<void>;
  /** Return only after both writers are confirmed stopped. Retain files and protected receipts. */
  stop(workspace: ManagedWorkspace): Promise<void>;
  /** Requires old writer fencing and verifies ownership before deleting workspace-owned storage. */
  delete(workspace: ManagedWorkspace): Promise<void>;
  stopUnallocated(binding: WorkspaceBinding): Promise<void>;
  deleteUnallocated(binding: WorkspaceBinding): Promise<void>;
}
export interface MachineWorkspaceCapacity { cpuMillis: number; memoryBytes: number }

export class WorkspaceLifecycleError extends Error {
  constructor(readonly code: 'stale_generation' | 'binding_conflict' | 'storage_unavailable' | 'image_rejected'
    | 'operation_conflict' | 'capacity_unavailable' | 'internal_error') { super(code); }
}
