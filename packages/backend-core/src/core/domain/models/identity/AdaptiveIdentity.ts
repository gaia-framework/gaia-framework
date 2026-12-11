import { containsSensitiveConversationRecallText } from '../../services/conversation-recall/ConversationRecallPolicy.js';

export const identityModes = ['off', 'use', 'learn'] as const;
export type IdentityMode = (typeof identityModes)[number];

export const journalKinds = ['experience', 'reflection', 'preference', 'lesson'] as const;
export type JournalKind = (typeof journalKinds)[number];

export interface IdentityOwner {
  readonly userId: string;
  readonly assistantId: string | null;
}

/** Transport capabilities for an eligible conversation. Fresh and consent still gate each request. */
export const identityVoiceRoutes = {
  managed: { profile: true, selfMemoryTools: true, learnsFromFinalSpeech: true },
  gateway: { profile: true, selfMemoryTools: true, learnsFromFinalSpeech: true },
  direct: { profile: false, selfMemoryTools: false, learnsFromFinalSpeech: false },
} as const;

export interface IdentityWorkerStatus {
  readonly status: 'running' | 'stale' | 'unavailable';
  readonly lastSeenAt: string | null;
  /** Age of the oldest admitted, unfinished event belonging to this identity. */
  readonly oldestPendingAgeMs: number | null;
}

export interface IdentitySettings {
  readonly worker: IdentityWorkerStatus;
  readonly mode: IdentityMode;
  readonly available: boolean;
  readonly learningAvailable: boolean;
  readonly conversationLearningEnabled: boolean;
  readonly historyEnabled: boolean;
  readonly reflectionConfigured: boolean;
  readonly shadow: boolean;
  readonly voiceRoutes: typeof identityVoiceRoutes;
  readonly revision: number;
}

export interface JournalEntry {
  readonly id: string;
  readonly kind: JournalKind;
  readonly content: string;
  readonly projectId: string | null;
  readonly conversationId: string;
  readonly messageId: string;
  readonly evidence: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly revision: number;
  readonly pinned: boolean;
  readonly retired: boolean;
  readonly author: 'identity' | 'owner' | 'shared';
}

export interface JournalImpact {
  readonly entries: number;
  readonly affectedTendenciesTruncated: boolean;
  readonly affectedTendencies: { id: string; content: string }[];
  readonly derivedEntries: number;
  readonly sharedLessons: number;
}

export interface JournalPage {
  readonly entries: JournalEntry[];
  readonly nextCursor?: string;
}

export interface ProfileChangePage {
  readonly entries: (JournalEntry & { previousContent?: string; causeEntryId?: string })[];
  readonly nextCursor?: string;
}

export interface JournalQuery {
  /** Internal snapshot boundary for stable voice-session context. */
  readonly recordedBefore?: number;
  readonly query?: string;
  readonly kind?: JournalKind;
  readonly projectId?: string | null;
  readonly author?: JournalEntry['author'];
  readonly status?: 'active' | 'retired';
  readonly from?: string;
  readonly to?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export const identityRelations = ['derived_from', 'contradicts', 'supersedes'] as const;
export type IdentityRelation = (typeof identityRelations)[number];
export interface JournalDetail {
  entry: JournalEntry;
  related: { relation: IdentityRelation | 'same_experience' | 'supports'; entry: JournalEntry }[];
  actions: { functionName: string; status: string }[];
}
export interface ReflectionProposal {
  /** Assigned only by the bounded worker comparison, never by a caller or a model tool. */
  readonly corroborates?: { id: string; revision: number };
  readonly related?: { id: string; revision: number; relation: IdentityRelation };
  readonly kind: JournalKind;
  readonly content: string;
  readonly evidence: string;
}

/** A durable key is distinct from a provider, display name, device or project. */
export function identityKey(owner: IdentityOwner): string {
  return owner.assistantId === null ? 'builtin' : 'assistant/' + owner.assistantId;
}

/** A lookup or instruction alone establishes no new experience. Keep independent reports in mixed turns. */
export function isReflectionEvidence(span: string): boolean {
  const original = span.trim().replace(/^(?:hey|okay|ok)[, ]+/iu, '');
  const text = original.replace(
    /^[\p{L}\p{M}-]+(?:\s+[\p{L}\p{M}-]+){0,2}[, ]\s*(?:,\s*)*(?=(?:what|who|which|where|when|why|how|can you|could you|do you|tell me)\b)/iu,
    '',
  );
  if (!text || /[?？]\s*$/u.test(text)) return false;
  const request =
    /^(?:(?:please|just)\s+)*(?:(?:what|who|which|where|when|why|how)\s+(?:[\p{L}-]+\s+){0,2}(?:was|were|is|are|did|do|does|can|could|would|should|many|much)\b|do you|did (?:you|we|i)|can (?:you|we)|could you|would you|will you|tell me|remind me|remember when|if you (?:(?:do not|don['’]t|cannot|can['’]t|actually|can|truly) )*(?:recall|remember|know)|only (?:answer|reply)|answer only|do not guess|don['’]t guess|say (?:you|only)|search|look up|check your|use (?:your|the tool|search_self_memories)|(?:get|search|propose)_self_memor)/iu;
  return !request.test(original) && !request.test(text);
}

/** In a mixed lookup turn, ignore follow-up directions unless the span provides its own experiential claim. */
export function eligibleReflectionSpans(spans: readonly string[]): string[] {
  const evidence = spans.filter(isReflectionEvidence);
  if (evidence.length === spans.length) return evidence;
  return evidence.filter((span) =>
    /\b(?:I|we|you|your|our|my|the|that|this)\b[^?!]{0,100}\b(?:\p{L}+ed|did|was|were|felt|made|gave|meant|said|chose|sang|spoke|helped|worked|took|prefer|noticed|liked|love|found|heard|think|appreciate)\b/iu.test(
      span,
    ),
  );
}

export function supportedProposals(
  proposals: readonly ReflectionProposal[],
  source: string,
): ReflectionProposal[] {
  const seen = new Set<string>();
  const spans = eligibleReflectionSpans(
    [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(source)].map((part) =>
      part.segment.trim(),
    ),
  );
  return proposals
    .map((item) => {
      const raw = item.evidence.trim();
      const pair = /^"([\s\S]+)"$|^“([\s\S]+)”$/u.exec(raw);
      const inner = pair?.[1] ?? pair?.[2];
      const evidence = !source.includes(raw) && inner && source.includes(inner) ? inner : raw;
      return { ...item, evidence };
    })
    .filter(({ kind, content, evidence }) => {
      const key = kind + '\n' + content.trim().normalize('NFC').toLowerCase();
      if (
        !content.trim() ||
        containsSensitiveConversationRecallText(content) ||
        content.length > 800 ||
        evidence.trim().length < 4 ||
        evidence.length > 1200 ||
        !source.includes(evidence) ||
        !spans.some((span) => span.includes(evidence) || evidence.includes(span)) ||
        seen.has(key)
      )
        return false;
      seen.add(key);
      return true;
    })
    .slice(0, 4);
}
