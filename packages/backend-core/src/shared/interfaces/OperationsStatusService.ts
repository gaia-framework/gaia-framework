export interface OperationsStatusSnapshot {
  version: string;
  commit: string | null;
  deploymentMode: string;
  processRole: string;
  migrationMode: string;
  ready: boolean;
  dependencies: Readonly<Record<string, 'ready' | 'unavailable'>>;
  observedAt: string;
}

export interface OperationsStatusService {
  getStatus(): Promise<OperationsStatusSnapshot>;
}
