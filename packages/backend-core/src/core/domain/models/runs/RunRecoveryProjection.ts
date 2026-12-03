import { RunStatus, RunStatusDetail } from './Run.js';
import type { ContentItem } from '../messages/Message.js';

export interface RunRecoveryProjection {
  runId: string;
  conversationId: string;
  status: RunStatus;
  statusDetail?: RunStatusDetail;
  latestSequence: number;
  partialMessageId?: string | null;
  partialContentItems: ContentItem[];
  resultMessageId?: string | null;
  errorMessage?: string | null;
  errorCode?: string | null;
  errorRetryable?: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  terminalAt?: Date | null;
}
