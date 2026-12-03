import type {
  ConversationRecallChunk,
  RankedConversationRecallChunk,
  TokenCounter,
} from "./ConversationRecallEvalTypes.js";
import { fuseRankedConversationRecallCandidates } from "../../../src/core/domain/services/conversation-recall/ConversationRecallPolicy.js";

export const CONVERSATION_RECALL_RRF_K = 60;

export function fuseConversationRecallRanks(
  lexical: readonly RankedConversationRecallChunk[],
  semantic: readonly RankedConversationRecallChunk[],
  limit: number,
  lexicalWeight = 1,
  semanticWeight = 1,
): readonly RankedConversationRecallChunk[] {
  return fuseRankedConversationRecallCandidates(lexical, semantic, limit, lexicalWeight, semanticWeight, CONVERSATION_RECALL_RRF_K);
}

export function suppressCoveredConversationRanges(
  ranked: readonly RankedConversationRecallChunk[],
  _tokens: TokenCounter,
): readonly RankedConversationRecallChunk[] {
  const selected: RankedConversationRecallChunk[] = [];
  for (const candidate of ranked) {
    if (!isFullyCovered(candidate.chunk, selected.map(item => item.chunk))) selected.push(candidate);
  }
  return selected.map((candidate, index) => ({ ...candidate, rank: index + 1 }));
}

function isFullyCovered(candidate: ConversationRecallChunk, selected: readonly ConversationRecallChunk[]): boolean {
  const sameConversation = selected.filter(item => item.conversationId === candidate.conversationId);
  return candidate.sourceSpans.every(span => sameConversation.some(item => item.sourceSpans.some(existing =>
    existing.messageId === span.messageId
    && existing.startOffset <= span.startOffset
    && existing.endOffset >= span.endOffset)));
}
