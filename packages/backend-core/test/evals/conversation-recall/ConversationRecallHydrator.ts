import type {
  ConversationRecallFixture,
  HydratedConversationRecallResult,
  RankedConversationRecallChunk,
  TokenCounter,
} from "./ConversationRecallEvalTypes.js";
import { extractFinalText, hashConversationText } from "./ConversationTextExtractor.js";
import { splitText } from "./ConversationChunker.js";

export interface ConversationRecallHydrationOptions {
  readonly defaultResults?: number;
  readonly maximumResults?: number;
  readonly maximumExcerptTokens?: number;
  readonly maximumTotalTokens?: number;
}

const DEFAULT_OPTIONS = {
  defaultResults: 5,
  maximumResults: 10,
  maximumExcerptTokens: 1000,
  maximumTotalTokens: 4000,
} as const;

export function hydrateConversationRecallResults(
  ranked: readonly RankedConversationRecallChunk[],
  fixtures: readonly ConversationRecallFixture[],
  userId: string,
  tokens: TokenCounter,
  options: ConversationRecallHydrationOptions = {},
): readonly HydratedConversationRecallResult[] {
  const settings = { ...DEFAULT_OPTIONS, ...options };
  const requestedLimit = Math.min(settings.defaultResults, settings.maximumResults);
  const fixtureById = new Map(fixtures.map(fixture => [fixture.conversation.id, fixture]));
  const results: HydratedConversationRecallResult[] = [];
  let remainingTokens = settings.maximumTotalTokens;

  for (const candidate of ranked) {
    if (results.length >= requestedLimit || remainingTokens <= 0) break;
    const fixture = fixtureById.get(candidate.chunk.conversationId);
    if (!fixture || fixture.deleted || !fixture.accessibleUserIds.includes(userId)) continue;

    const messagesById = new Map(fixture.messages.map(message => [message.id, message]));
    const canonical = candidate.chunk.sourceSpans.map(span => {
      const message = messagesById.get(span.messageId);
      if (!message || (message.role !== "user" && message.role !== "assistant")) return undefined;
      const fullText = extractFinalText(message.content);
      const expectedHash = candidate.chunk.sourceContentHashes[message.id];
      if (!fullText || expectedHash !== hashConversationText(fullText)) return undefined;
      if (span.startOffset < 0 || span.endOffset <= span.startOffset || span.endOffset > fullText.length) return undefined;
      return { message, text: fullText.slice(span.startOffset, span.endOffset) };
    }).filter((item): item is NonNullable<typeof item> => item !== undefined);
    if (canonical.length === 0) continue;

    const metadataTokens = tokens.count(`${fixture.conversation.title}\n${candidate.chunk.timestamp.toISOString()}\n${candidate.chunk.startSequence}-${candidate.chunk.endSequence}`);
    const excerptBudget = Math.min(settings.maximumExcerptTokens, remainingTokens - metadataTokens);
    if (excerptBudget <= 0) break;
    const hydratedMessages: HydratedConversationRecallResult["messages"][number][] = [];
    let excerptTokens = 0;
    for (const item of canonical) {
      const roleLabel = item.message.role === "user" ? "User" : "Assistant";
      const available = excerptBudget - excerptTokens - tokens.count(`${roleLabel}: `);
      if (available <= 0) break;
      const text = trimAtPreferredBoundary(item.text, available, tokens);
      if (!text) continue;
      const messageTokens = tokens.count(`${roleLabel}: ${text}`);
      hydratedMessages.push({
        id: item.message.id,
        sequence: item.message.sequence,
        role: item.message.role as "user" | "assistant",
        text,
        timestamp: item.message.timestamp ?? fixture.conversation.createdAt ?? new Date(0),
      });
      excerptTokens += messageTokens;
    }
    if (hydratedMessages.length === 0) continue;

    const tokenCount = metadataTokens + excerptTokens;
    results.push({
      chunkId: candidate.chunk.id,
      conversationId: fixture.conversation.id,
      title: fixture.conversation.title,
      startSequence: hydratedMessages[0].sequence,
      endSequence: hydratedMessages[hydratedMessages.length - 1].sequence,
      timestamp: candidate.chunk.timestamp,
      messages: hydratedMessages,
      excerptTokenCount: excerptTokens,
      tokenCount,
    });
    remainingTokens -= tokenCount;
  }
  return results;
}

function trimAtPreferredBoundary(text: string, maximumTokens: number, tokens: TokenCounter): string {
  if (tokens.count(text) <= maximumTokens) return text;
  const [piece] = splitText(text, maximumTokens, tokens);
  return piece ?? "";
}
