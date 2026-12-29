import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type {
  ConversationRecallEvidenceMessage,
  ConversationRecallResult,
  ConversationRecallSearchInput,
  ConversationRecallSearchOutput,
  ConversationRecallSemanticMode,
  RankedConversationRecallChunk,
} from "../../../domain/models/conversation-recall/ConversationRecall.js";
import type { ConversationRecallCanonicalRepository } from "../../../domain/ports/repositories/conversations/ConversationRecallCanonicalRepository.js";
import type { ConversationRecallSearchRepository } from "../../../domain/ports/repositories/conversations/ConversationRecallSearchRepository.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import {
  combineConversationRecallEmbeddingChunks,
  fuseConversationRecallRanks,
  normalizeConversationRecallDateRange,
  normalizeConversationRecallQuery,
  type ConversationRecallTokenCounter,
} from "../../../domain/services/conversation-recall/ConversationRecallPolicy.js";
import { prioritizeNamedTopics } from "../../../domain/services/conversation-recall/ConversationSearchGuidance.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import type { ConversationRecallPreferenceAppService } from "./ConversationRecallPreferenceAppService.js";
import type { ConversationRecallSearchAppService } from "./ConversationRecallSearchAppService.js";
import type { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";

const DEFAULT_MODEL = "openai/text-embedding-3-small";

function searchMode(lexical: readonly RankedConversationRecallChunk[], semantic: readonly RankedConversationRecallChunk[]) {
  if (lexical.length > 0 && semantic.length > 0) return "hybrid";
  if (semantic.length > 0) return "semantic";
  return "lexical";
}

@injectable()
export class ConversationRecallSearchAppServiceImpl implements ConversationRecallSearchAppService {
  constructor(
    @inject(CoreTypes.ConversationRecallSearchRepository) private readonly searchRepository: ConversationRecallSearchRepository,
    @inject(CoreTypes.ConversationRecallCanonicalRepository) private readonly canonicalRepository: ConversationRecallCanonicalRepository,
    @inject(CoreTypes.ConversationRecallPreferenceAppService) private readonly preferences: ConversationRecallPreferenceAppService,
    @inject(CoreTypes.EmbeddingService) private readonly embeddingService: EmbeddingService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metrics: MetricsService,
    @inject(CoreTypes.ConversationRecallTokenCounter) private readonly tokens: ConversationRecallTokenCounter,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generations?: EmbeddingProjectionGenerationRepository,
  ) {}

  async search(input: ConversationRecallSearchInput): Promise<ConversationRecallSearchOutput> {
    const startedAt = Date.now();
    if (!(await this.preferences.isEnabled(input.userId))) return { results: [], resultCount: 0, mode: "lexical" };
    const query = normalizeConversationRecallQuery(input.query, this.positiveInteger("conversationRecall.search.maxQueryCharacters", 512));
    const dateRange = normalizeConversationRecallDateRange(input);
    const maxResults = Math.min(this.positiveInteger("conversationRecall.search.maxResults", 10), Math.max(1, Math.floor(input.maxResults ?? this.positiveInteger("conversationRecall.search.defaultResults", 5))));
    const common = {
      contextScope: input.contextScope,
      ...(input.conversationAssistantId !== undefined && { conversationAssistantId: input.conversationAssistantId }),
      ...(input.identityAssistantId !== undefined && { identityAssistantId: input.identityAssistantId }),
      userId: input.userId,
      defaultEnabled: this.defaultEnabled(),
      conversationId: input.conversationId,
      activeContext: input.activeContext,
      ...(dateRange ?? {}),
    };

    const semanticMode = input.lexicalOnly ? "disabled" : this.semanticMode();
    // When an exact identifier is mandatory, use that literal for lexical
    // retrieval. Keep the original query for semantic retrieval and relevance.
    const lexicalQuery = input.lexicalIdentifier ?? query;
    const lexicalPromise = this.searchRepository.searchLexical({ ...common, query: lexicalQuery, limit: this.positiveInteger("conversationRecall.search.lexicalCandidates", 24) });
    const semanticPromise = semanticMode === "disabled" ? Promise.resolve<readonly RankedConversationRecallChunk[]>([]) : this.searchSemantic(common, query);
    const [lexicalResult, semanticResult] = await Promise.allSettled([lexicalPromise, semanticPromise]);
    if (semanticMode === "required" && semanticResult.status === "rejected") throw semanticResult.reason;
    if (lexicalResult.status === "rejected" && (semanticMode === "disabled" || semanticResult.status === "rejected")) {
      throw new Error("Conversation recall search is temporarily unavailable");
    }
    const lexical = lexicalResult.status === "fulfilled" ? lexicalResult.value : [];
    const semantic = semanticResult.status === "fulfilled" ? semanticResult.value : [];
    const mode = searchMode(lexical, semantic);
    const ranked = fuseConversationRecallRanks(
      lexical,
      semantic,
      maxResults * 3,
      this.number("conversationRecall.search.lexicalWeight", 1),
      this.number("conversationRecall.search.semanticWeight", 1),
      this.positiveInteger("conversationRecall.search.rrfK", 60),
    );
    const candidates = input.lexicalIdentifier
      ? prioritizeNamedTopics(ranked, query, input.lexicalIdentifier)
      : ranked;
    const results = await this.hydrate(candidates, input.userId, maxResults, input.contextScope, input.identityAssistantId);
    this.recordMetrics(mode, lexical.length, semantic.length, results.length, startedAt);
    return { results, resultCount: results.length, mode };
  }

  async validateSemanticConfiguration(): Promise<boolean> {
    if (this.semanticMode() === "disabled") return false;
    try {
      const legacyModel = this.configService.getOptionalString("conversationRecall.search.semantic.model");
      const profile = this.configService.getOptionalString("ai.embeddings.features.conversationRecall") ?? "defaultTextRetrieval";
      await this.embeddingService.resolveSpace(legacyModel ? { model: legacyModel } : { profile });
      return true;
    } catch (error) {
      if (this.semanticMode() === "required") throw error;
      this.logger.warn("Conversation recall semantic search is unavailable; lexical search remains active", { profile: "configured" });
      return false;
    }
  }

  private async searchSemantic(common: { contextScope?: ContextScope; userId: string; defaultEnabled: boolean; conversationId?: string; activeContext?: NonNullable<ConversationRecallSearchInput['activeContext']>; dateFrom?: Date; dateTo?: Date }, query: string): Promise<readonly RankedConversationRecallChunk[]> {
    const target = this.generations ? await this.generations.getTarget("conversation-recall", "primary") : null;
    if (this.generations && !target?.activeGeneration) return [];
    const space = target?.activeGeneration && this.generations ? await this.generations.getSpace(target.activeGeneration.embeddingSpaceKey) : null;
    const model = space?.model ?? this.embeddingModel();
    const vector = combineConversationRecallEmbeddingChunks(space
      ? (await this.embeddingService.embedInSpace(query, "query", space)).map(result => ({ text: result.text, embedding: [...result.embedding], chunkIndex: result.chunkIndex, model: result.space.model, dimension: result.space.dimension, embeddingSpaceKey: result.space.key }))
      : await this.embeddingService.createEmbedding(query, model));
    const minimum = Math.max(-1, Math.min(1, this.number("conversationRecall.search.minSemanticSimilarity", 0.4)));
    return (await this.searchRepository.searchSemantic({
      ...common,
      generationId: target?.activeGeneration?.id ?? `${model}:${vector.length}`,
      embeddingSpaceKey: space?.key ?? `${model}:${vector.length}`,
      metric: space?.metric ?? "cosine",
      embedding: vector,
      dimension: vector.length,
      minSimilarity: minimum,
      limit: this.positiveInteger("conversationRecall.search.semanticCandidates", 24),
    })).filter(candidate => Number.isFinite(candidate.score) && candidate.score >= minimum);
  }

  private async hydrate(ranked: readonly RankedConversationRecallChunk[], userId: string, maxResults: number, contextScope?: ContextScope, identityAssistantId?: string | null): Promise<ConversationRecallResult[]> {
    const maximumExcerpt = this.positiveInteger("conversationRecall.search.maxExcerptTokens", 1_000);
    const maximumTotal = this.positiveInteger("conversationRecall.search.maxTotalTokens", 4_000);
    const hydrated: ConversationRecallResult[] = [];
    const emittedSpans = new Map<string, Array<{ start: number; end: number }>>();
    let used = 0;
    for (const candidate of ranked) {
      if (hydrated.length >= maxResults || used >= maximumTotal) break;
      const candidateResult = await this.canonicalRepository.hydrateCandidate({
        userId,
        contextScope,
        ...(identityAssistantId !== undefined && { identityAssistantId }),
        defaultEnabled: this.defaultEnabled(),
        conversationId: candidate.chunk.conversationId,
        chunkId: candidate.chunk.id,
        startSequence: candidate.chunk.startSequence,
        endSequence: candidate.chunk.endSequence,
        maximumTokens: Math.min(maximumExcerpt, maximumTotal - used),
      });
      if (!candidateResult) {
        this.metrics.incrementCounter("gaia.conversation_recall.search.stale_candidates");
        continue;
      }
      const result = this.removePreviouslyEmittedSpans(candidateResult, emittedSpans);
      if (!result || result.tokenCount > maximumTotal - used) continue;
      hydrated.push(result);
      used += result.tokenCount;
      this.recordEmittedSpans(result.messages, emittedSpans);
    }
    return hydrated.slice(0, maxResults);
  }

  private removePreviouslyEmittedSpans(
    result: ConversationRecallResult,
    emitted: ReadonlyMap<string, readonly { start: number; end: number }[]>,
  ): ConversationRecallResult | undefined {
    const messages = result.messages.flatMap(message => this.subtractEvidenceSpan(message, emitted.get(message.messageId) ?? []));
    if (messages.length === 0) return undefined;
    const tokenCount = this.tokens.count(`${result.title}\n${messages.map(message => `${message.role}: ${message.text}`).join("\n\n")}`);
    return {
      ...result,
      startSequence: Math.min(...messages.map(message => message.sequence)),
      endSequence: Math.max(...messages.map(message => message.sequence)),
      startedAt: new Date(Math.min(...messages.map(message => message.createdAt.getTime()))),
      endedAt: new Date(Math.max(...messages.map(message => message.createdAt.getTime()))),
      messages,
      tokenCount,
    };
  }

  private subtractEvidenceSpan(
    message: ConversationRecallEvidenceMessage,
    covered: readonly { start: number; end: number }[],
  ): ConversationRecallEvidenceMessage[] {
    if (covered.length === 0) return [message];
    const sourceStart = message.sourceStartOffset ?? 0;
    const sourceEnd = message.sourceEndOffset ?? sourceStart + message.text.length;
    let remaining = [{ start: sourceStart, end: sourceEnd }];
    for (const interval of covered) {
      remaining = remaining.flatMap(candidate => {
        if (interval.end <= candidate.start || interval.start >= candidate.end) return [candidate];
        const pieces: Array<{ start: number; end: number }> = [];
        if (interval.start > candidate.start) pieces.push({ start: candidate.start, end: interval.start });
        if (interval.end < candidate.end) pieces.push({ start: interval.end, end: candidate.end });
        return pieces;
      });
    }
    return remaining.filter(span => span.end > span.start).map(span => {
      const relativeStart = span.start - sourceStart;
      const relativeEnd = span.end - sourceStart;
      const rawText = message.text.slice(relativeStart, relativeEnd);
      const leadingWhitespace = rawText.length - rawText.trimStart().length;
      const trailingWhitespace = rawText.length - rawText.trimEnd().length;
      const start = span.start + leadingWhitespace;
      const end = span.end - trailingWhitespace;
      return {
        ...message,
        text: rawText.trim(),
        excerpted: message.excerpted || start > sourceStart || end < sourceEnd,
        sourceStartOffset: start,
        sourceEndOffset: end,
      };
    }).filter(candidate => candidate.text.length > 0 && candidate.sourceEndOffset! > candidate.sourceStartOffset!);
  }

  private recordEmittedSpans(
    messages: readonly ConversationRecallEvidenceMessage[],
    emitted: Map<string, Array<{ start: number; end: number }>>,
  ): void {
    for (const message of messages) {
      const start = message.sourceStartOffset ?? 0;
      const end = message.sourceEndOffset ?? start + message.text.length;
      const intervals = emitted.get(message.messageId) ?? [];
      intervals.push({ start, end });
      intervals.sort((left, right) => left.start - right.start || left.end - right.end);
      emitted.set(message.messageId, intervals);
    }
  }

  private recordMetrics(mode: string, lexical: number, semantic: number, returned: number, startedAt: number): void {
    this.metrics.incrementCounter("gaia.conversation_recall.search.requests", 1, { mode });
    this.metrics.recordHistogram("gaia.conversation_recall.search.duration_ms", Date.now() - startedAt, { mode });
    this.metrics.recordHistogram("gaia.conversation_recall.search.lexical_candidates", lexical, { mode });
    this.metrics.recordHistogram("gaia.conversation_recall.search.semantic_candidates", semantic, { mode });
    this.metrics.recordHistogram("gaia.conversation_recall.search.results", returned, { mode });
  }

  private semanticMode(): ConversationRecallSemanticMode { return this.configService.getOptional<ConversationRecallSemanticMode>("conversationRecall.search.semantic.mode") ?? "auto"; }
  private embeddingModel(): string { return this.configService.getOptionalString("conversationRecall.search.semantic.model") ?? DEFAULT_MODEL; }
  private defaultEnabled(): boolean { return this.configService.getOptionalBoolean("conversationRecall.userDefaultEnabled") ?? true; }
  private positiveInteger(key: string, fallback: number): number { const value = this.configService.getOptionalNumber(key); return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback; }
  private number(key: string, fallback: number): number { const value = this.configService.getOptionalNumber(key); return value !== undefined && Number.isFinite(value) ? value : fallback; }
}
