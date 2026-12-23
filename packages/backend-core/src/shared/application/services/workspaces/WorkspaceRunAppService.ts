import {
  WorkspaceRun,
  WorkspaceRunnerProvider,
  type WorkspaceRunPage,
  type WorkspaceRunPageOptions,
} from "../../../domain/models/workspaces/WorkspaceRun.js";
import type { WorkspaceGuiWaitAuthority } from './desktop/WorkspaceGuiWaitAuthority.js';
export type { WorkspaceRunPage, WorkspaceRunPageOptions } from '../../../domain/models/workspaces/WorkspaceRun.js';

export interface WorkspaceRunAppService {
  startRun(args: {
    userId: string;
    parentRunId?: string;
    conversationId?: string;
    runnerImage: string;
    runnerProvider: WorkspaceRunnerProvider;
    profileId?: string;
    computerId?: string;
    /** Admission requirement; image names are not capability declarations. */
    requiresGui?: boolean;
    metadata?: any;
    expiresAt?: Date;
    maxDurationMs?: number;
    idleTimeoutMs?: number;
    abortSignal?: AbortSignal;
    durable?: boolean;
  }): Promise<{ run: WorkspaceRun, vncPassword?: string, vncHostPort?: string }>;
  usesIsolatedGit?(run: WorkspaceRun): boolean;
  verifyIsolatedGitRunnerCredential?(runToken: string): Promise<{
    readonly run: WorkspaceRun; readonly expiresAt: string; readonly localSupervisor?: boolean;
  }>;
  usesGuiActivities?(run: WorkspaceRun): boolean;
  withPrivateGuiActivity?<T>(run: WorkspaceRun, action: string, perform: () => Promise<T>): Promise<T>;
  finishRun(runId: string, error?: string, signal?: AbortSignal): Promise<void>;
  getRun(runId: string): Promise<WorkspaceRun | null>;
  requireActiveRun(runId: string, userId: string, parentRunId?: string): Promise<WorkspaceRun>;
  /** Read-only wait binding with live owner/parent/lifecycle and original allocation checks, independent of route readiness. */
  readGuiControlWaitAuthority?(runId: string,userId: string,parentRunId: string): Promise<WorkspaceGuiWaitAuthority>;
  listActiveRuns(userId: string): Promise<WorkspaceRun[]>;
  verifyRunTokenAndGetRun(runToken: string, transport?: 'standard-socket'): Promise<WorkspaceRun>;
  /** GUI requires the original verified credential expiry and a current running durable GUI Run. */
  verifyGuiRunnerCredential?(runToken: string): Promise<{ readonly run: WorkspaceRun; readonly expiresAt: string }>;
  /** Transport registration/ready only; starting requires the original live launch authority. */
  verifyGuiRunnerTransportCredential?(runToken: string): Promise<{ readonly run: WorkspaceRun; readonly expiresAt: string }>;
  getVncPassword(runId: string, userId: string): Promise<string | undefined>;
  renewCredentials?(runId: string, renewalToken: string, generation: number): Promise<{
    runToken: string;
    expiresAt: string;
    generation: number;
  }>;
  listRetainedRuns?(userId: string, options?: WorkspaceRunPageOptions): Promise<WorkspaceRun[]>;
  listRetainedRunsPage?(userId: string, options?: WorkspaceRunPageOptions): Promise<WorkspaceRunPage>;
  inspectOwnedRun?(runId: string, userId: string): Promise<WorkspaceRun>;
  deleteRetainedRun?(runId: string, userId: string): Promise<void>;
  attachRunWorkspaces?(userId: string, conversationId: string, parentRunId: string, workspaceIds: string[], abortSignal?: AbortSignal): Promise<void>;
  onRunTerminal?(parentRunId: string, userId: string): Promise<void>;
  reconcileDurableRuns?(abortSignal?: AbortSignal): Promise<void>;
  reconcileToolInvocation?(input: {
    userId: string;
    parentRunId: string;
    providerToolCallId: string;
    toolName: string;
    argumentsJson: string;
    abortSignal?: AbortSignal;
  }): Promise<{ status: 'completed'; executionStatus: 'succeeded' | 'failed'; output: unknown } | { status: 'unknown' }>;
}
