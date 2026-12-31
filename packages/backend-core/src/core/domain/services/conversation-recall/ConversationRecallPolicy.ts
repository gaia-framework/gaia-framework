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

export interface ObservedConversation {
  conversationId: string;
  topic?: string;
  messages: readonly { messageId: string; text: string; sequence: number; role?: string }[];
}

function distinctTerms(text: string) {
  return new Set(text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu));
}

type ObservedMessage = ObservedConversation["messages"][number];

// A recent-topic lookup has no search text. When the last turn echoes an
// already stated decision, prefer the original that names the topic. Keep
// questions, later corrections and replies with new details in contention.
function repeatsTopic(
  message: ObservedMessage,
  messages: readonly ObservedMessage[],
  topic: string | undefined,
  words: ReadonlySet<string>,
): boolean {
  if (!topic || message.role !== "assistant" || words.size < 4) return false;
  const original = messages.find(row => row.sequence === message.sequence - 1 && row.role === "user");
  if (!original || /[?？]/u.test(original.text)) return false;
  const prior = distinctTerms(original.text);
  const namesTopic = [...distinctTerms(topic)].some(term => prior.has(term) && !words.has(term));
  if (!namesTopic || prior.size <= words.size) return false;
  const novel = [...words].filter(word => !prior.has(word));
  if (!novel.length) return true;

  // Prefer an exchange starting at the original statement only for a
  // substantially shorter restatement ending in a verbatim phrase. A changed
  // number, different ending or a more detailed response stays the anchor.
  // A separate one-word receipt can precede a short paraphrase. Do not
  // count that receipt as part of the paraphrase's new information.
  const receipt = /^\s*[\p{L}\p{M}]+[.!。！]\s+/u.test(message.text);
  if (novel.length > (receipt ? 3 : 2) || novel.some(word => /\p{N}/u.test(word))) return false;
  const tokens = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const reply = tokens(message.text);
  const statement = tokens(original.text);
  if (reply.length * 4 > statement.length * 3) return false;
  const ending = reply.slice(-4);
  return statement.some((_, i) => ending.every((word, offset) => statement[i + offset] === word));
}

// A follow-up can replace a fact without repeating the search terms.
// Keep only a consecutive owner statement from the same observed excerpt.
// Its content is never stored with the citation.
function followingStatement(messages: readonly ObservedMessage[], message: ObservedMessage) {
  if (message.role !== "user") return undefined;
  const next = messages.find(row => row.sequence === message.sequence + 1 && row.role === "user");
  if (!next?.text.trim() || /[?？]/u.test(next.text)) return undefined;
  return { messageId: next.messageId, text: next.text };
}

// The answer may quote the correction verbatim while mentioning both
// choices. Prefer that phrase to scattered words shared with the title.
export function sharesEvidencePhrase(answer: string, evidence: string) {
  const tokens = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const phrases = (text: string) => {
    const words = tokens(text);
    return words.slice(3).map((_, i) => words.slice(i, i + 4).join(" "));
  };
  const requested = new Set(phrases(answer));
  return phrases(evidence).some(phrase => requested.has(phrase));
}

export function answerEvidenceScore(answer: string, evidence: string) {
  const words = distinctTerms(evidence);
  let exact = 0;
  let inflection = false;
  for (const term of distinctTerms(answer)) {
    if (term.length < 4 && !/\p{N}/u.test(term)) continue;
    if (words.has(term)) exact++;
    // A regular plural may break a tie between already observed statements.
    // Literal matches always win. Never expand IDs, numbers or search filters.
    else if (/^[a-z]{4,}$/u.test(term) && (words.has(term + "s")
      || (term.endsWith("s") && term.length > 4 && words.has(term.slice(0, -1))))) inflection = true;
  }
  return exact || (inflection ? 0.5 : 0);
}

// A recent-topic request has no lexical query. Keep earlier owner statements
// from the same six-message sample until we can compare them with the reply.
// For a targeted search, only retain the statement immediately preceding
// a matching assistant reply, and only if the same excerpt included it.
function earlierStatements(hit: ObservedConversation, selected: ObservedMessage, targeted: boolean) {
  if (targeted) {
    if (selected.role !== "assistant") return [];
    const prior = hit.messages.find(row => row.role === "user" && row.sequence === selected.sequence - 1);
    return prior?.text.trim() && !/[?？]/u.test(prior.text) ? [{ messageId: prior.messageId, text: prior.text }] : [];
  }
  if (hit.topic === undefined) return [];
  return hit.messages
    .filter(row => row.role === "user" && row.sequence < selected.sequence && row.text.trim())
    .sort((a, b) => b.sequence - a.sequence)
    .slice(0, 5)
    .map(({ messageId, text }) => ({ messageId, text }));
}

// Point to one of the exact messages returned by the tool. Several search
// results may describe the same chat, so group before applying the link limit.
export function selectConversationEvidence(evidence: readonly ObservedConversation[], query = "") {
  const terms = distinctTerms(query);
  type Match = { message: ObservedMessage; score: number; hit: ObservedConversation };
  const best = new Map<string, Match>();
  for (const hit of evidence) {
    const { conversationId, messages, topic } = hit;
    for (const message of messages) {
      if (!message.text.trim()) continue;
      const words = distinctTerms(message.text);
      // A short receipt like "OK" should point back to the substantive turn.
      // Retain short replies when they actually match the question.
      const overlap = [...words].filter(term => terms.has(term)).length;
      const shortReceipt = message.role === "assistant" && words.size <= 2;
      const echo = !terms.size && repeatsTopic(message, messages, topic, words);
      const score = !overlap && (shortReceipt || echo) ? -1 : overlap;
      const current = best.get(conversationId);
      if (!current || score > current.score || (score === current.score && message.sequence > current.message.sequence)) {
        best.set(conversationId, { message, score, hit });
      }
    }
  }
  return Array.from(best, ([conversationId, { message, hit }]) => {
    const following = terms.size ? followingStatement(hit.messages, message) : undefined;
    const earlier = earlierStatements(hit, message, terms.size > 0);
    return {
      conversationId, messageId: message.messageId, text: message.text,
      ...(following && { following }), ...(earlier.length && { earlier }),
    };
  });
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

function recallTurn(messages: readonly ConversationRecallSourceMessage[]): ConversationRecallTurn {
  const last = messages[messages.length - 1];
  return {
    conversationId: messages[0].conversationId,
    messages,
    startSequence: messages[0].sequence,
    endSequence: last.sequence,
    timestamp: last.timestamp,
  };
}

export function groupConversationRecallTurns(
  messages: readonly ConversationRecallSourceMessage[],
): readonly ConversationRecallTurn[] {
  const turns: ConversationRecallTurn[] = [];
  let current: ConversationRecallSourceMessage[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    turns.push(recallTurn(current));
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
  return createConversationRecallChunkBuilder(input)(input.messages, true);
}

/** Carry only the open turn and the overlapping window between ordered canonical pages. */
export function createConversationRecallChunkBuilder(input: {
  readonly conversation: Conversation & { readonly id: string };
  readonly tokens: ConversationRecallTokenCounter;
  readonly policy?: ConversationRecallChunkingPolicy;
  readonly fromSequence?: number;
}) {
  const recallConversation = { ...input.conversation, title: sanitizeConversationRecallTitle(input.conversation.title) };
  const policy = input.policy ?? DEFAULT_CONVERSATION_RECALL_CHUNKING_POLICY;
  const turns: ConversationRecallChunkDraft[] = [];
  let pending: ConversationRecallSourceMessage[] = [];
  const flush = () => {
    if (!pending.length) return;
    const turn = recallTurn(pending);
    for (const draft of splitOversizedTurn(recallConversation, turn, policy.maximumTokens, policy.overlapTokens, input.tokens)) {
      turns.push(draft);
    }
    pending = [];
  };
  return (messages: readonly Message[], final = false): readonly ConversationRecallChunkDraft[] => {
    for (const message of extractConversationRecallMessages({ conversation: input.conversation, messages })) {
      if (input.fromSequence !== undefined && message.sequence < input.fromSequence) continue;
      if (message.role === "user") flush();
      pending.push(message);
    }
    if (final) flush();
    return packConversationRecallWindows(recallConversation, turns, policy, input.tokens, final);
  };
}

function packConversationRecallWindows(
  recallConversation: Conversation & { readonly id: string },
  turns: ConversationRecallChunkDraft[],
  policy: ConversationRecallChunkingPolicy,
  tokens: ConversationRecallTokenCounter,
  final: boolean,
) {
  const chunks: ConversationRecallChunkDraft[] = [];
  let start = 0;
  while (start < turns.length) {
    const selected: ConversationRecallChunkDraft[] = [];
    let cursor = start;
    while (cursor < turns.length && selected.length < policy.maximumTurns) {
      const candidate = [...selected, turns[cursor]];
      const candidateTokens = countWindow(recallConversation.title, candidate, tokens);
      if (selected.length > 0 && candidateTokens > policy.maximumTokens) break;
      selected.push(turns[cursor]);
      cursor += 1;
      if (candidateTokens >= policy.targetTokens) break;
    }
    // Only a later complete turn can tell us whether to emit the terminal window's overlap.
    if (cursor >= turns.length && !final) break;
    chunks.push(combineChunkDrafts(recallConversation, selected, tokens));
    if (cursor >= turns.length) {
      start = cursor;
      break;
    }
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
  turns.splice(0, start);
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
  if (splitsSurrogatePair) {
    return bounded + (direction === "forward" ? 1 : -1);
  }
  return bounded;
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
