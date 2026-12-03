/** A request's evidence survives consumption of the transcript review cursor. */
export interface VoiceRequestEvidence {
  id: string;
  messageId: string;
  contextRevision: number;
  text: string;
  mediaIds: string[];
  spans?: Array<{
    entryId: string;
    start: number;
    text: string;
    prefixHash: string
  }>;
}

export type VoiceRequestState = 'collecting' | 'awaiting_clarification' | 'accepted_for_dispatch' | 'admitted' | 'resolved' | 'cancelled' | 'needs_attention';

export interface VoiceRequestContext {
  id: string;
  revision: number;
  state: VoiceRequestState;
  evidence: VoiceRequestEvidence[];
  instruction?: string;
  mediaIds?: string[];
  supportingEvidenceIds?: string[];
  summary: string;
  question?: {
    id: string;
    text: string;
    source?: 'live' | 'backend';
    messageId?: string
  };
  originMessageId?: string;
  displayName?: string;
  questionAnnouncement?: { questionId: string; attemptedAt: number };
  lastReviewedInputRevision: number;
  followUpTaskId?: string;
}

export interface VoicePendingRequest {
  id: string;
  revision: number;
  state: VoiceRequestState;
  summary: string;
  question?: {
    id: string;
    text: string;
    source?: 'live' | 'backend';
    messageId?: string
  };
  originMessageId?: string;
  displayName?: string;
  runId?: string;
}

export interface VoiceRequestTarget {
  requestId: string;
  expectedRevision: number
}

/** Resolving retained input evidence is separate from authorizing its interpreted task action. */
export interface VoiceRequestSourceResolution extends VoiceRequestTarget {
  evidence: VoiceRequestEvidence;
  supportingEvidenceIds: string[];
  earliestContextRevision: number;
  mediaIds?: string[];
  applied?: boolean;
}

export interface VoiceRequestCommand {
  commandId: string;
  expectedRevision: number;
  kind: 'clarification' | 'cancel';
  questionId?: string;
  text?: string;
}
