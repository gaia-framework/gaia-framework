export type WorkflowSource =
  | { kind: 'watcher'; id: string; mode?: 'per-match' | 'per-item' }
  | { kind: 'schedule'; recurrenceRule: string; timezone: string; catchUpLimit?: number }
  | { kind: 'device_event'; id: string; event: string; streamKey?: string }
  | { kind: 'webhook'; id: string }
  | {
      kind: 'github_webhook';
      installationId: string;
      repositoryId: string;
      repository: string;
      event: 'pull_request';
      action?: string;
    };

export interface BindingInput {
  version: number;
  source: WorkflowSource;
  runtimeProfile?: string;
  mapping?: Record<string, string[]>;
}
export interface WorkflowBinding extends BindingInput {
  id: string;
  workflowId: string;
  userId: string;
  generation: number;
  status: 'active' | 'paused' | 'retired' | 'needs_attention';
  runtimeProfile: string;
  cursor: number;
  readyAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastError: string | null;
}
