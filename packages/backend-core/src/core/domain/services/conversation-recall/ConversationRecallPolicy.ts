import { createHash, randomUUID } from "node:crypto";
import type { Conversation } from "../../models/conversation/Conversation.js";
import type { ContentItem, Message } from "../../models/messages/Message.js";
import type { TextEmbeddingChunk } from "../../models/embeddings/TextEmbedding.js";
import type {
  ConversationRecallChunkDraft,
  ConversationRecallDateRange,
  ConversationRecallSourceMessage,
  ConversationRecallSourceSpan,
  ConversationRecallTurn,
  RankedConversationRecallChunk,
} from "../../models/conversation-recall/ConversationRecall.js";
import { ConversationRecallValidationError } from "../../models/conversation-recall/ConversationRecall.js";

export const CONVERSATION_RECALL_CHUNKER_VERSION = 2;
export const CONVERSATION_RECALL_PROJECTION_SCHEMA_VERSION = 2;
export const CONVERSATION_RECALL_EXTRACTION_POLICY_VERSION = 1;
export const CONVERSATION_RECALL_TARGET_TOKENS = 600;
export const CONVERSATION_RECALL_MAXIMUM_CHUNK_TOKENS = 900;
export const CONVERSATION_RECALL_OVERLAP_TOKENS = 150;
export const CONVERSATION_RECALL_MAXIMUM_TURNS = 8;
export const CONVERSATION_RECALL_RRF_K = 60;
export const CONVERSATION_RECALL_MAX_QUERY_CHARACTERS = 512;

export interface ConversationRecallTokenCounter {
  count(text: string): number;
  truncate(text: string, maximumTokens: number): string;
}

const ISO_INSTANT_WITH_TIMEZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):(\d{2}))$/u;

export function parseConversationRecallInstant(value: string, field: "dateFrom" | "dateTo"): Date {
  const parts = ISO_INSTANT_WITH_TIMEZONE.exec(value);
  if (!parts || !hasValidIsoInstantParts(parts)) {
    throw new ConversationRecallValidationError(`${field} must be a timezone-aware ISO-8601 instant`);
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new ConversationRecallValidationError(`${field} must be a timezone-aware ISO-8601 instant`);
  }
  return date;
}

function hasValidIsoInstantParts(parts: RegExpExecArray): boolean {
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const hour = Number(parts[4]);
  const minute = Number(parts[5]);
  const second = Number(parts[6] ?? "0");
  const milliseconds = Number((parts[7] ?? "").padEnd(3, "0").slice(0, 3));
  const offsetHour = Number(parts[10] ?? "0");
  const offsetMinute = Number(parts[11] ?? "0");
  if (hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) return false;
  const calendar = new Date(Date.UTC(year, month - 1, day, hour, minute, second, milliseconds));
  return calendar.getUTCFullYear() === year
    && calendar.getUTCMonth() === month - 1
    && calendar.getUTCDate() === day;
}

export function normalizeConversationRecallDateRange(input: ConversationRecallDateRange): ConversationRecallDateRange | undefined {
  const dateFrom = normalizeRecallDate(input.dateFrom, "dateFrom");
  const dateTo = normalizeRecallDate(input.dateTo, "dateTo");
  if (!dateFrom && !dateTo) return undefined;
  if (dateFrom && dateTo && dateFrom.getTime() > dateTo.getTime()) {
    throw new ConversationRecallValidationError("dateFrom must not be after dateTo");
  }
  return Object.freeze({ dateFrom, dateTo });
}

export function isWithinConversationRecallDateRange(date: Date, range?: ConversationRecallDateRange): boolean {
  if (!range) return true;
  const timestamp = date.getTime();
  return (!range.dateFrom || timestamp >= range.dateFrom.getTime())
    && (!range.dateTo || timestamp <= range.dateTo.getTime());
}

function normalizeRecallDate(value: Date | undefined, field: "dateFrom" | "dateTo"): Date | undefined {
  if (!value) return undefined;
  if (!Number.isFinite(value.getTime())) throw new ConversationRecallValidationError(`${field} must be a valid date`);
  return new Date(value.getTime());
}

export interface ConversationRecallChunkingPolicy {
  readonly targetTokens: number;
  readonly maximumTokens: number;
  readonly overlapTokens: number;
  readonly maximumTurns: number;
}

export interface ConversationRecallTextSpan {
  readonly text: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

export const DEFAULT_CONVERSATION_RECALL_CHUNKING_POLICY: ConversationRecallChunkingPolicy = {
  targetTokens: CONVERSATION_RECALL_TARGET_TOKENS,
  maximumTokens: CONVERSATION_RECALL_MAXIMUM_CHUNK_TOKENS,
  overlapTokens: CONVERSATION_RECALL_OVERLAP_TOKENS,
  maximumTurns: CONVERSATION_RECALL_MAXIMUM_TURNS,
};

const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/iu,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/iu,
  /\b(?:sk|pk|rk|ghp|github_pat|xox[baprs]|AKIA|ASIA)[-_][A-Za-z0-9_-]{12,}\b/u,
  /\b(?:password|passphrase|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret)\s*[:=]\s*["']?\S{8,}/iu,
];

export function extractConversationRecallMessages(input: {
  readonly conversation: Conversation & { readonly id: string };
  readonly messages: readonly Message[];
}): readonly ConversationRecallSourceMessage[] {
  return input.messages
    .filter(message => message.role === "user" || message.role === "assistant")
    .map(message => {
      if (!message.id || message.sequence === undefined || message.sequence === null) return undefined;
      const text = extractConversationRecallText(message.content);
      if (!text || containsSensitiveConversationRecallText(text)) return undefined;
      return {
        id: message.id,
        conversationId: input.conversation.id,
        sequence: message.sequence,
        role: message.role as "user" | "assistant",
        text,
        timestamp: message.timestamp ?? input.conversation.createdAt ?? new Date(0),
        contentHash: hashConversationRecallText(text),
      } satisfies ConversationRecallSourceMessage;
    })
    .filter((message): message is ConversationRecallSourceMessage => message !== undefined)
    .sort((left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id));
}

export function extractConversationRecallText(content: readonly ContentItem[]): string {
  return content
    .filter((item): item is ContentItem & { type: "text"; text: string } => item.type === "text")
    .map(item => item.text.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

export function containsSensitiveConversationRecallText(text: string): boolean {
  return SENSITIVE_TEXT_PATTERNS.some(pattern => pattern.test(text));
}

export function sanitizeConversationRecallTitle(title: string): string {
  const normalized = title.normalize("NFC").trim();
  return normalized && !containsSensitiveConversationRecallText(normalized) ? normalized : "Conversation";
}

export function normalizeConversationRecallQuery(query: string, maximumCharacters = CONVERSATION_RECALL_MAX_QUERY_CHARACTERS): string {
  const normalized = query.normalize("NFC").replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();
  if (!normalized) throw new Error("Conversation recall query cannot be blank");
  if (normalized.length > maximumCharacters) throw new Error(`Conversation recall query cannot exceed ${maximumCharacters} characters`);
  for (const character of normalized) {
    const code = character.codePointAt(0);
    if (code !== undefined && code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      throw new Error("Conversation recall query contains unsupported control characters");
    }
  }
  return normalized;
}

export function combineConversationRecallEmbeddingChunks(chunks: readonly TextEmbeddingChunk[]): number[] {
  if (chunks.length === 0) throw new Error("Embedding provider returned no vectors");
  const dimension = chunks[0].embedding.length;
  if (dimension === 0) throw new Error("Embedding provider returned an empty vector");
  const mean = new Array<number>(dimension).fill(0);
  for (const chunk of chunks) {
    if (chunk.embedding.length !== dimension) throw new Error("Embedding provider returned vectors with inconsistent dimensions");
    chunk.embedding.forEach((value, index) => {
      if (!Number.isFinite(value)) throw new Error("Embedding provider returned a non-finite vector value");
      mean[index] += value / chunks.length;
    });
  }
  const magnitude = Math.sqrt(mean.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(magnitude) || magnitude === 0) throw new Error("Embedding provider returned a zero-magnitude vector");
  return mean.map(value => value / magnitude);
}

export function hashConversationRecallText(text: string): string {
  return createHash("sha256").update(text.normalize("NFC")).digest("hex");
}

export function groupConversationRecallTurns(
  messages: readonly ConversationRecallSourceMessage[],
): readonly ConversationRecallTurn[] {
  const turns: ConversationRecallTurn[] = [];
  let current: ConversationRecallSourceMessage[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    turns.push({
      conversationId: current[0].conversationId,
      messages: current,
      startSequence: current[0].sequence,
      endSequence: current[current.length - 1].sequence,
      timestamp: current[current.length - 1].timestamp,
    });
    current = [];
  };
  for (const message of messages) {
    if (message.role === "user" && current.length > 0) flush();
    current.push(message);
  }
  flush();
  return turns;
}

export function buildConversationRecallChunks(input: {
  readonly conversation: Conversation & { readonly id: string };
  readonly messages: readonly Message[];
  readonly tokens: ConversationRecallTokenCounter;
  readonly policy?: ConversationRecallChunkingPolicy;
  readonly fromSequence?: number;
}): readonly ConversationRecallChunkDraft[] {
  const recallConversation = { ...input.conversation, title: sanitizeConversationRecallTitle(input.conversation.title) };
  const policy = input.policy ?? DEFAULT_CONVERSATION_RECALL_CHUNKING_POLICY;
  const extracted = extractConversationRecallMessages(input)
    .filter(message => input.fromSequence === undefined || message.sequence >= input.fromSequence);
  const turns = groupConversationRecallTurns(extracted)
    .flatMap(turn => splitOversizedTurn(recallConversation, turn, policy.maximumTokens, policy.overlapTokens, input.tokens));
  const chunks: ConversationRecallChunkDraft[] = [];
  let start = 0;
  while (start < turns.length) {
    const selected: ConversationRecallChunkDraft[] = [];
    let cursor = start;
    while (cursor < turns.length && selected.length < policy.maximumTurns) {
      const candidate = [...selected, turns[cursor]];
      const candidateTokens = countWindow(recallConversation.title, candidate, input.tokens);
      if (selected.length > 0 && candidateTokens > policy.maximumTokens) break;
      selected.push(turns[cursor]);
      cursor += 1;
      if (candidateTokens >= policy.targetTokens) break;
    }
    chunks.push(combineChunkDrafts(recallConversation, selected, input.tokens));
    if (cursor >= turns.length) break;
    let overlapStart = selected.length;
    let overlapTokens = 0;
    for (let index = selected.length - 1; index >= 0; index -= 1) {
      const turnTokens = selected[index].tokenCount;
      if (overlapTokens + turnTokens > policy.overlapTokens && overlapTokens > 0) break;
      overlapTokens += turnTokens;
      overlapStart = index;
    }
    start = Math.max(start + 1, cursor - (selected.length - overlapStart));
  }
  return chunks;
}

export function splitConversationRecallText(
  text: string,
  maximumTokens: number,
  tokens: ConversationRecallTokenCounter,
): readonly string[] {
  return splitConversationRecallTextSpans(text, maximumTokens, 0, tokens).map(span => span.text);
}

export function splitConversationRecallTextSpans(
  text: string,
  maximumTokens: number,
  overlapTokens: number,
  tokens: ConversationRecallTokenCounter,
): readonly ConversationRecallTextSpan[] {
  if (maximumTokens <= 0) return [];
  const outer = trimSourceSpan(text, 0, text.length);
  if (!outer) return [];
  if (tokens.count(outer.text) <= maximumTokens) return [outer];

  const spans: ConversationRecallTextSpan[] = [];
  let startOffset = outer.startOffset;
  while (startOffset < outer.endOffset) {
    const maximumEnd = findMaximumTokenEnd(text, startOffset, outer.endOffset, maximumTokens, tokens);
    const preferredEnd = choosePreferredEnd(text, startOffset, maximumEnd, outer.endOffset);
    const span = trimSourceSpan(text, startOffset, preferredEnd);
    if (!span) break;
    spans.push(span);
    if (span.endOffset >= outer.endOffset) break;

    const overlapStart = overlapTokens > 0
      ? findOverlapStart(text, span.startOffset, span.endOffset, overlapTokens, tokens)
      : span.endOffset;
    const nextStart = normalizeUtf16Boundary(text, overlapStart, "forward");
    startOffset = nextStart > span.startOffset ? nextStart : span.endOffset;
  }
  return spans;
}

export function renderConversationRecallSourceSpans(spans: readonly ConversationRecallSourceSpan[]): string {
  return spans.map(renderSourceSpan).join("\n\n");
}

export function fuseConversationRecallRanks(
  lexical: readonly RankedConversationRecallChunk[],
  semantic: readonly RankedConversationRecallChunk[],
  limit: number,
  lexicalWeight = 1,
  semanticWeight = 1,
  rrfK = CONVERSATION_RECALL_RRF_K,
): readonly RankedConversationRecallChunk[] {
  return fuseRankedConversationRecallCandidates(lexical, semantic, limit, lexicalWeight, semanticWeight, rrfK);
}

export interface ConversationRecallRankedCandidate<TChunk> {
  readonly chunk: TChunk;
  readonly rank: number;
  readonly score: number;
  readonly source: "lexical" | "semantic" | "hybrid";
}

export function fuseRankedConversationRecallCandidates<TChunk extends {
  readonly id: string;
  readonly conversationId: string;
  readonly startSequence: number;
  readonly timestamp: Date;
}>(
  lexical: readonly ConversationRecallRankedCandidate<TChunk>[],
  semantic: readonly ConversationRecallRankedCandidate<TChunk>[],
  limit: number,
  lexicalWeight = 1,
  semanticWeight = 1,
  rrfK = CONVERSATION_RECALL_RRF_K,
): readonly ConversationRecallRankedCandidate<TChunk>[] {
  const candidates = new Map<string, { chunk: TChunk; score: number }>();
  addRanks(candidates, lexical, lexicalWeight, rrfK);
  addRanks(candidates, semantic, semanticWeight, rrfK);
  return [...candidates.values()]
    .sort((left, right) => right.score - left.score
      || right.chunk.timestamp.getTime() - left.chunk.timestamp.getTime()
      || left.chunk.conversationId.localeCompare(right.chunk.conversationId)
      || left.chunk.startSequence - right.chunk.startSequence)
    .slice(0, limit)
    .map((candidate, index) => ({ chunk: candidate.chunk, rank: index + 1, score: candidate.score, source: "hybrid" }));
}

export function resolveConversationRecallRebuildSequence(input: {
  readonly dirtyFromSequence?: number;
  readonly activeChunks: readonly { startSequence: number; endSequence: number }[];
  readonly fullRebuildRequired: boolean;
}): number {
  if (input.fullRebuildRequired || input.dirtyFromSequence === undefined || input.activeChunks.length === 0) return 1;
  const containingIndex = input.activeChunks.findIndex(chunk => chunk.endSequence >= input.dirtyFromSequence!);
  if (containingIndex <= 0) return 1;
  return input.activeChunks[containingIndex - 1].startSequence;
}

function renderSourceSpan(span: ConversationRecallSourceSpan): string {
  return `${span.role === "user" ? "User" : "Assistant"}: ${span.text}`;
}

function splitOversizedTurn(
  conversation: Conversation & { readonly id: string },
  turn: ConversationRecallTurn,
  maximumTokens: number,
  overlapTokens: number,
  tokens: ConversationRecallTokenCounter,
): readonly ConversationRecallChunkDraft[] {
  const fullSpans = turn.messages.map(toFullSourceSpan);
  const body = renderConversationRecallSourceSpans(fullSpans);
  if (tokens.count(`Conversation: ${conversation.title}\n\n${body}`) <= maximumTokens) {
    return [createChunkDraft(conversation, fullSpans, tokens)];
  }
  const allowance = Math.max(1, maximumTokens - tokens.count(conversation.title) - 8);
  const fragments = turn.messages.flatMap(message => splitSourceMessage(message, allowance, overlapTokens, tokens));
  const groups: ConversationRecallSourceSpan[][] = [];
  let current: ConversationRecallSourceSpan[] = [];
  for (const fragment of fragments) {
    const candidate = [...current, fragment];
    if (current.length > 0 && tokens.count(renderConversationRecallSourceSpans(candidate)) > allowance) {
      groups.push(current);
      current = [fragment];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) groups.push(current);
  return groups.map(group => createChunkDraft(conversation, group, tokens));
}

function createChunkDraft(
  conversation: Conversation & { readonly id: string },
  sources: readonly ConversationRecallSourceSpan[],
  tokens: ConversationRecallTokenCounter,
): ConversationRecallChunkDraft {
  const body = renderConversationRecallSourceSpans(sources);
  const embeddingText = `Conversation: ${conversation.title}\n\n${body}`;
  return {
    id: randomUUID(),
    conversationId: conversation.id,
    title: conversation.title,
    body,
    embeddingText,
    startSequence: Math.min(...sources.map(source => source.sequence)),
    endSequence: Math.max(...sources.map(source => source.sequence)),
    timestamp: new Date(Math.max(...sources.map(source => source.timestamp.getTime()))),
    tokenCount: tokens.count(embeddingText),
    contentHash: hashConversationRecallText(embeddingText),
    sources,
  };
}

function combineChunkDrafts(
  conversation: Conversation & { readonly id: string },
  chunks: readonly ConversationRecallChunkDraft[],
  tokens: ConversationRecallTokenCounter,
): ConversationRecallChunkDraft {
  const sources = [...new Map(chunks.flatMap(chunk => chunk.sources).map(source => [sourceSpanKey(source), source])).values()]
    .sort((left, right) => left.sequence - right.sequence
      || left.startOffset - right.startOffset
      || left.messageId.localeCompare(right.messageId));
  return createChunkDraft(conversation, sources, tokens);
}

function countWindow(title: string, chunks: readonly ConversationRecallChunkDraft[], tokens: ConversationRecallTokenCounter): number {
  return tokens.count(`Conversation: ${title}\n\n${chunks.map(chunk => chunk.body).join("\n\n")}`);
}

function toFullSourceSpan(message: ConversationRecallSourceMessage): ConversationRecallSourceSpan {
  return {
    messageId: message.id,
    conversationId: message.conversationId,
    sequence: message.sequence,
    role: message.role,
    text: message.text,
    timestamp: message.timestamp,
    contentHash: message.contentHash,
    startOffset: 0,
    endOffset: message.text.length,
  };
}

function splitSourceMessage(
  message: ConversationRecallSourceMessage,
  maximumTokens: number,
  overlapTokens: number,
  tokens: ConversationRecallTokenCounter,
): readonly ConversationRecallSourceSpan[] {
  const roleTokens = tokens.count(`${message.role === "user" ? "User" : "Assistant"}: `);
  const textBudget = Math.max(1, maximumTokens - roleTokens);
  return splitConversationRecallTextSpans(message.text, textBudget, overlapTokens, tokens).map(span => ({
    ...toFullSourceSpan(message),
    ...span,
  }));
}

function sourceSpanKey(span: ConversationRecallSourceSpan): string {
  return `${span.messageId}:${span.startOffset}:${span.endOffset}`;
}

function trimSourceSpan(text: string, startOffset: number, endOffset: number): ConversationRecallTextSpan | undefined {
  let start = normalizeUtf16Boundary(text, startOffset, "forward");
  let end = normalizeUtf16Boundary(text, endOffset, "backward");
  while (start < end && /\s/u.test(text[start])) start += 1;
  while (end > start && /\s/u.test(text[end - 1])) end -= 1;
  start = normalizeUtf16Boundary(text, start, "forward");
  end = normalizeUtf16Boundary(text, end, "backward");
  return start < end ? { text: text.slice(start, end), startOffset: start, endOffset: end } : undefined;
}

function findMaximumTokenEnd(
  text: string,
  startOffset: number,
  endOffset: number,
  maximumTokens: number,
  tokens: ConversationRecallTokenCounter,
): number {
  let low = Math.min(endOffset, startOffset + 1);
  let high = endOffset;
  let best = low;
  while (low <= high) {
    const rawMiddle = Math.floor((low + high) / 2);
    const middle = normalizeUtf16Boundary(text, rawMiddle, "backward");
    if (middle <= startOffset) {
      low = rawMiddle + 1;
      continue;
    }
    if (tokens.count(text.slice(startOffset, middle)) <= maximumTokens) {
      best = middle;
      low = rawMiddle + 1;
    } else {
      high = rawMiddle - 1;
    }
  }
  return Math.max(startOffset + 1, normalizeUtf16Boundary(text, best, "backward"));
}

function choosePreferredEnd(text: string, startOffset: number, maximumEnd: number, absoluteEnd: number): number {
  if (maximumEnd >= absoluteEnd) return absoluteEnd;
  const minimumUsefulEnd = startOffset + Math.floor((maximumEnd - startOffset) * 0.5);
  const paragraph = text.lastIndexOf("\n\n", maximumEnd - 1);
  if (paragraph + 2 >= minimumUsefulEnd) return paragraph + 2;

  const segment = text.slice(startOffset, maximumEnd);
  let sentenceEnd = -1;
  for (const match of segment.matchAll(/(?<=[.!?])\s+/gu)) sentenceEnd = startOffset + (match.index ?? 0) + match[0].length;
  if (sentenceEnd >= minimumUsefulEnd) return sentenceEnd;

  for (let index = maximumEnd; index > minimumUsefulEnd; index -= 1) {
    if (/\s/u.test(text[index - 1])) return index;
  }
  return maximumEnd;
}

function findOverlapStart(
  text: string,
  startOffset: number,
  endOffset: number,
  overlapTokens: number,
  tokens: ConversationRecallTokenCounter,
): number {
  let low = startOffset;
  let high = endOffset;
  let best = endOffset;
  while (low <= high) {
    const rawMiddle = Math.floor((low + high) / 2);
    const middle = normalizeUtf16Boundary(text, rawMiddle, "forward");
    if (tokens.count(text.slice(middle, endOffset)) <= overlapTokens) {
      best = middle;
      high = rawMiddle - 1;
    } else {
      low = rawMiddle + 1;
    }
  }
  for (let index = best; index < endOffset; index += 1) {
    if (index > startOffset && /\s/u.test(text[index - 1])) return normalizeUtf16Boundary(text, index, "forward");
  }
  return best;
}

function normalizeUtf16Boundary(text: string, offset: number, direction: "forward" | "backward"): number {
  const bounded = Math.max(0, Math.min(text.length, offset));
  if (bounded <= 0 || bounded >= text.length) return bounded;
  const previous = text.charCodeAt(bounded - 1);
  const current = text.charCodeAt(bounded);
  const splitsSurrogatePair = previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff;
  return splitsSurrogatePair ? bounded + (direction === "forward" ? 1 : -1) : bounded;
}

function addRanks<TChunk extends { readonly id: string }>(
  candidates: Map<string, { chunk: TChunk; score: number }>,
  ranked: readonly ConversationRecallRankedCandidate<TChunk>[],
  weight: number,
  rrfK: number,
): void {
  ranked.forEach((candidate, index) => {
    const existing = candidates.get(candidate.chunk.id);
    candidates.set(candidate.chunk.id, {
      chunk: candidate.chunk,
      score: (existing?.score ?? 0) + weight / (rrfK + index + 1),
    });
  });
}
