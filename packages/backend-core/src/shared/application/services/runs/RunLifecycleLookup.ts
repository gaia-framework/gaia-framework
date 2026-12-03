export interface RunLifecycleState {
  conversationId: string;
  status: string;
  statusDetail?: string;
  cancelRequestedAt?: Date | null;
}

/** Owner-scoped lifecycle information for services that coordinate with Runs. */
export interface RunLifecycleLookup {
  getRunState(runId: string, userId: string): Promise<RunLifecycleState | null>;
  subscribeCancellation?(runId: string, listener: () => void): Promise<() => void>;
  getWorkspaceComputerId?(runId: string, userId: string): Promise<string | undefined>;
}
