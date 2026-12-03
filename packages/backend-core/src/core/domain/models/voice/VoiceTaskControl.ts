export interface VoiceTaskHold {
  id: string;
  question: string;
  evidenceId: string;
  kind?: 'clarification' | 'review_failure' | 'review_pending';
}

/** Semantic task version is independent of repository concurrency revision. */
export interface VoiceTaskControl {
  sessionId: string;
  userId: string;
  taskId: string;
  taskRevision: number;
  revision: number;
  runId: string;
  state: 'active' | 'correcting' | 'cancelled';
  hold?: VoiceTaskHold;
  holds?: VoiceTaskHold[];
  reconcilesRunIds: string[];
}
