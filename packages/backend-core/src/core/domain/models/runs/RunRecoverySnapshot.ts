import { RunStatus, RunStatusDetail } from './Run.js';
import { PendingRunApproval } from './RunApproval.js';
import type { ContentItem, MessageVoiceMetadata } from '../messages/Message.js';
import type { MessageWebSources } from '../messages/MessageWebSources.js';

export interface RunRecoveryPartialMessage {
  voice?: MessageVoiceMetadata;
  messageId?: string | null;
  contentItems: ContentItem[];
  conversationSources?: Array<{ conversationId: string; messageId: string; title: string; timestamp?: string }>;
  webSources?: MessageWebSources;
}

export interface RunRecoverySnapshot {
  voiceContext?: {
    sessionId: string;
    taskId: string;
    taskRevision: number;
    holdId: string;
    answerFailure?: { commandId: string };
    question: string
  };
  runId: string;
  conversationId: string;
  status: RunStatus;
  statusDetail?: RunStatusDetail;
  latestSequence: number;
  partialMessage: RunRecoveryPartialMessage | null;
  resultMessageId?: string | null;
  errorMessage?: string | null;
  errorCode?: string | null;
  errorRetryable?: boolean | null;
  pendingApproval?: PendingRunApproval | null;
}
