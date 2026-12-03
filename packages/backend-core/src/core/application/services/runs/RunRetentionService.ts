export interface RunRetentionResult {
  deletedLeases: number;
  deletedSnapshots: number;
  deletedRecoveryProjections: number;
  prunedToolInvocationProviderRefs: number;
  deletedEvents: number;
  deletedRuns: number;
}

export interface RunRetentionService {
  prune(now?: Date): Promise<RunRetentionResult>;
}