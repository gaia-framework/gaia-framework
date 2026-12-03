/** Revocable GUI credentials shared by workspace lifecycle and GUI tool adapters. */
export interface WorkspaceGuiCredentialCache {
  set(runId: string, password: string, ttlSeconds?: number): Promise<void>;
  get(runId: string): Promise<string | undefined>;
  delete(runId: string): Promise<void>;
}
