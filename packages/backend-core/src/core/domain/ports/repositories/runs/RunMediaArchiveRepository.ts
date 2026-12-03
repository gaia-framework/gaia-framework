import type { MediaContentItem } from '../../../models/messages/Message.js';
import type { RunApprovalJsonValue } from '../../../models/runs/RunApproval.js';
import type { RunExecutionAuthority } from '../../../models/runs/RunExecutionSettings.js';

export interface ArchivedRunMedia {
  readonly runId: string;
  readonly id: string;
  readonly format: string;
  readonly media: MediaContentItem;
  readonly protectedTemplate: RunApprovalJsonValue[];
}

/** Immutable Run-scoped originals, separate from the bounded model input. */
export interface RunMediaArchiveRepository {
  get(runId: string, id: string): Promise<ArchivedRunMedia | null>;
  list(runId: string, after?: string, limit?: number): Promise<ArchivedRunMedia[]>;
  put(value: ArchivedRunMedia, authority: RunExecutionAuthority): Promise<void>;
}
