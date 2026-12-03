const reasons = {
  writer_unconfirmed: 'GAIA cannot confirm whether the previous workspace is still writing. Its storage remains reserved.',
  storage_unavailable: 'GAIA could not verify the original workspace storage. Recovery requires an operator.',
} as const;

export type WorkspacePoolRecoveryReason = keyof typeof reasons;

/** Public reasons are a closed set. Kubernetes API responses and host error strings never become management output. */
export function workspacePoolRecoveryReason(message: string | null | undefined): WorkspacePoolRecoveryReason | undefined {
  if (message === reasons.writer_unconfirmed) return 'writer_unconfirmed';
  if (message === reasons.storage_unavailable) return 'storage_unavailable';
  return undefined;
}

export class WorkspacePoolRecoveryError extends Error {
  readonly publicMessage: string;

  constructor(readonly reason: WorkspacePoolRecoveryReason, detail: string) {
    super(detail);
    this.name = 'WorkspacePoolRecoveryError';
    this.publicMessage = reasons[reason];
  }
}
