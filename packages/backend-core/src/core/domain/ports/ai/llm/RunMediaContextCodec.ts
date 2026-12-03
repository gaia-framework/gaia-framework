import type { ResolvedMediaContentItem } from '../../../models/messages/Message.js';
import type { RunApprovalJsonValue } from '../../../models/runs/RunApproval.js';

/** A provider-native media block that can be durably stored and reopened. */
export interface RunContextMediaPart {
  readonly path: string;
  readonly content: ResolvedMediaContentItem;
  /** Native shape without a delivery URL or inline bytes. */
  readonly template: RunApprovalJsonValue;
}

export interface RunMediaContextCodec<T> {
  readonly format: string;
  inspect(items: readonly T[]): readonly RunContextMediaPart[];
  replace(items: readonly T[], references: ReadonlyMap<string, string>): T[];
  materialize(items: readonly T[], contents: ReadonlyMap<string, ResolvedMediaContentItem>): T[];
  reopen(template: RunApprovalJsonValue, content: ResolvedMediaContentItem, reference: string): T;
}
