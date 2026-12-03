export interface RunRecoveryService {
  recoverStaleRuns(): Promise<number>;
}
