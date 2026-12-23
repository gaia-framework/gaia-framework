import { WorkspaceRunnerProvider } from "../../../../../shared/domain/models/workspaces/WorkspaceRun.js";
import type { WorkspaceExecutionPlacement, WorkspaceProviderSelection } from '../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceLifecycleLease } from '../../models/WorkspaceLifecycleLease.js';

export interface WorkspaceLifecycleContext {
  lease: WorkspaceLifecycleLease;
  abortSignal?: AbortSignal;
}

export interface WorkspaceStorageBinding {
  workspace: string;
  state: string;
}

export interface LocalWorkspaceUpgrade {
  runId: string;
  storage: WorkspaceStorageBinding;
  privateState: string;
  image: string;
  gui: boolean;
}

export interface WorkspaceRunnerStartRequest {
  runId: string;
  runnerImage: string;
  runnerProvider: WorkspaceRunnerProvider;
  env: Record<string, string>;
  ports?: { portBindings?: Record<string, Array<{ HostPort: string; HostIp?: string }>>; exposedPorts?: Record<string, Record<string, never>> };
  metadata?: unknown;
  abortSignal?: AbortSignal;
  storage?: WorkspaceStorageBinding;
  placement?: WorkspaceExecutionPlacement;
  lifecycle?: WorkspaceLifecycleContext;
}

export interface WorkspaceRunnerStartResult {
  runnerId: string;
  status: 'running' | 'failed';
  startedAt: Date;
  vncHostPort?: string;
  error?: string;
}

export interface WorkspaceRunnerProviderService {
  poolPodLimit?(placement: WorkspaceExecutionPlacement): Promise<number>;
  startWorkspace(args: WorkspaceRunnerStartRequest): Promise<WorkspaceRunnerStartResult>;
  stopWorkspace(runnerId: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext,
    candidateName?: string): Promise<void>;
  inspectWorkspace(runnerId: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<unknown>;
  prepareLocalUpgrade?(upgrade: LocalWorkspaceUpgrade, placement: WorkspaceProviderSelection, signal: AbortSignal): Promise<string>;
  resolveImage?(image: string, placement?: WorkspaceProviderSelection, gui?: boolean): Promise<string>;
  prepareStorage?(storage: WorkspaceStorageBinding, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<void>;
  deleteStorage?(storage: WorkspaceStorageBinding, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<void>;
  isWorkspaceRunning?(runnerId: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<boolean>;
  inspectWorkspaceState?(runnerId: string, placement?: WorkspaceProviderSelection, lifecycle?: WorkspaceLifecycleContext): Promise<'starting' | 'running' | 'stopped'>;
}
