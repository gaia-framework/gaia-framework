import type { ContextScope } from '../../../models/projects/ContextScope.js';
import type {
  MemoryEvidence,
  MemoryClaim,
  LearnedMemory,
  MemoryActionKind,
  MemoryActionLink,
} from '../../../models/memories/ConsolidatedMemory.js';

export interface RealtimeSpeechPermit {
  userId: string;
  conversationId: string;
  revision: number;
  openedAt: number;
}

export interface FinalCallerTranscript {
  sessionId: string;
  entryId: string;
  text: string;
}

export interface MemoryFollowUp {
  nextCaption?: string;
  statementId: string;
  conversationId: string;
  statement: string;
  question: string;
  answerId: string;
  answer: string;
  observedAt: number;
}

export interface CognitiveMemoryStore {
  canLearnFrom?(userId: string, conversationId: string): Promise<boolean>;
  adjacentReplies?(userId: string, statementIds: string[]): Promise<MemoryFollowUp[]>;
  openRealtimeSpeech(userId: string, conversationId: string): Promise<RealtimeSpeechPermit | undefined>;
  captureRealtimeSpeech(permit: RealtimeSpeechPermit, transcript: FinalCallerTranscript): Promise<void>;
  runReceipts(
    userId: string,
    scope: ContextScope,
    query?: string,
  ): Promise<{ runId: string; conversationId: string; messageId: string; status: string; at: string }[]>;
  historicalFacts(
    userId: string,
    scope: ContextScope,
    query?: string,
    page?: {offset:number;limit:number;preferencesOnly?:boolean},
  ): Promise<{ id: string; content: string; recordedAt: string; endedAt: number | null }[]>;
  revisions(userId: string, id: string): Promise<{ content: string; recordedAt: string; sequence: number }[]>;
  reserveAction(
    userId: string,
    projectId: string | null,
    memoryId: string,
    kind: MemoryActionKind,
    fingerprint: string,
    /** Stable server-generated reservation for an idempotent standing action. */
    reservedResourceId?: string,
  ): Promise<MemoryActionLink>;
  confirmAction(resourceId: string): Promise<void>;
  hasCreatedAction?(
    userId: string,
    projectId: string | null,
    memoryId: string,
    kind: MemoryActionKind,
    fingerprint: string,
  ): Promise<boolean>;
  privateChat?(userId: string, conversationId: string): Promise<boolean>;
  learning(userId: string): Promise<boolean>;
  chatDefault(userId: string): Promise<boolean>;
  setChatDefault(userId: string, fresh: boolean): Promise<void>;
  setLearning(userId: string, enabled: boolean): Promise<void>;
  explicitPreferences(
    userId: string,
    scope: ContextScope,
    query?: string,
  ): Promise<
    { id: string; content: string; projectId: string | null; sourceConversationId: string | null }[]
  >;
  prioritize(userId: string, projectId: string | null, now: number): Promise<number>;
  lease(now: number, dailyLimit?: number, useStoredEmbeddings?: boolean): Promise<MemoryEvidence | null>;
  finish(evidence: MemoryEvidence, items: MemoryClaim[], now: number, shadow?: boolean): Promise<boolean>;
  retry(evidence: MemoryEvidence, now: number): Promise<void>;
  list(
    userId: string,
    scope?: ContextScope,
    kind?: MemoryClaim['kind'],
    query?: string,
    history?: boolean,
    messageIds?: readonly string[],
    state?: MemoryClaim['state'],
    linkedOnly?: boolean,
    page?: { limit: number; after?: { time: number; id: string } },
  ): Promise<LearnedMemory[]>;
  manage(
    userId: string,
    id: string,
    changes: { content?: string; pinned?: boolean; state?: 'open' | 'completed' | 'cancelled' },
    scope?: ContextScope,
  ): Promise<string | null>;
  forget(userId: string, id: string, scope?: ContextScope): Promise<boolean>;
}
