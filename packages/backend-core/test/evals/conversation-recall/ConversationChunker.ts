import { encoding_for_model, type Tiktoken } from "tiktoken";
import type {
  ConversationRecallChunk,
  ConversationRecallFixture,
  ConversationChunkStrategy,
  ConversationTurn,
  ExtractedConversationMessage,
  TokenCounter,
} from "./ConversationRecallEvalTypes.js";
import {
  extractSearchableConversationMessages,
  renderRoleLabeledMessage,
} from "./ConversationTextExtractor.js";
import { buildConversationRecallChunks as buildProductionConversationRecallChunks } from "../../../src/core/domain/services/conversation-recall/ConversationRecallPolicy.js";

interface WindowPolicy {
  readonly targetTokens: number;
  readonly maximumTokens: number;
  readonly overlapTokens: number;
  readonly maximumTurns: number;
}

const WINDOW_POLICIES: Record<"window-600" | "window-800", WindowPolicy> = {
  "window-600": { targetTokens: 600, maximumTokens: 900, overlapTokens: 150, maximumTurns: 8 },
  "window-800": { targetTokens: 800, maximumTokens: 1100, overlapTokens: 200, maximumTurns: 10 },
};

export class TiktokenCounter implements TokenCounter {
  private readonly encoder: Tiktoken = encoding_for_model("gpt-4o");

  count(text: string): number {
    return this.encoder.encode(text).length;
  }

  truncate(text: string, maximumTokens: number): string {
    if (maximumTokens <= 0) {
      return "";
    }
    const tokens = this.encoder.encode(text);
    return tokens.length <= maximumTokens
      ? text
      : new TextDecoder().decode(this.encoder.decode(tokens.slice(0, maximumTokens))).trim();
  }

  close(): void {
    this.encoder.free();
  }
}

export function buildConversationRecallChunks(
  fixtures: readonly ConversationRecallFixture[],
  strategy: ConversationChunkStrategy,
  tokens: TokenCounter,
): readonly ConversationRecallChunk[] {
  return fixtures.flatMap(fixture => buildFixtureChunks(fixture, strategy, tokens));
}

export function groupConversationTurns(
  messages: readonly ExtractedConversationMessage[],
): readonly ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  let current: ExtractedConversationMessage[] = [];

  const flush = (): void => {
    if (current.length === 0) {
      return;
    }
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
    if (message.role === "user" && current.length > 0) {
      flush();
    }
    current.push(message);
  }
  flush();
  return turns;
}

function buildFixtureChunks(
  fixture: ConversationRecallFixture,
  strategy: ConversationChunkStrategy,
  tokens: TokenCounter,
): readonly ConversationRecallChunk[] {
  const messages = extractSearchableConversationMessages(fixture);
  if (messages.length === 0) {
    return [];
  }
  if (strategy === "window-600") {
    return buildProductionConversationRecallChunks({
      conversation: fixture.conversation,
      messages: fixture.messages,
      tokens,
    }).map((chunk, index) => ({
      id: `${fixture.conversation.id}:${chunk.startSequence}-${chunk.endSequence}:${index}`,
      conversationId: chunk.conversationId,
      title: chunk.title,
      body: chunk.body,
      embeddingText: chunk.embeddingText,
      sourceMessageIds: [...new Set(chunk.sources.map(source => source.messageId))],
      sourceContentHashes: Object.fromEntries(chunk.sources.map(source => [source.messageId, source.contentHash])),
      sourceSpans: chunk.sources.map(source => ({
        messageId: source.messageId,
        startOffset: source.startOffset,
        endOffset: source.endOffset,
      })),
      roles: chunk.sources.map(source => source.role),
      startSequence: chunk.startSequence,
      endSequence: chunk.endSequence,
      timestamp: chunk.timestamp,
      tokenCount: chunk.tokenCount,
      accessibleUserIds: [...fixture.accessibleUserIds],
    }));
  }
  if (strategy === "message") {
    return messages.map((message, index) => createChunk(fixture, [message], index, tokens));
  }

  const turns = groupConversationTurns(messages);
  if (strategy === "turn") {
    return turns.flatMap((turn, index) => splitTurn(fixture, turn, 1100, index, tokens));
  }
  return buildWindowChunks(fixture, turns, WINDOW_POLICIES[strategy], tokens);
}

function buildWindowChunks(
  fixture: ConversationRecallFixture,
  turns: readonly ConversationTurn[],
  policy: WindowPolicy,
  tokens: TokenCounter,
): readonly ConversationRecallChunk[] {
  const normalizedTurns = turns.flatMap((turn, index) => splitTurn(fixture, turn, policy.maximumTokens, index, tokens));
  const chunks: ConversationRecallChunk[] = [];
  let start = 0;

  while (start < normalizedTurns.length) {
    const selected: ConversationRecallChunk[] = [];
    let cursor = start;
    while (cursor < normalizedTurns.length && selected.length < policy.maximumTurns) {
      const candidate = [...selected, normalizedTurns[cursor]];
      const candidateTokens = countChunkWindow(fixture.conversation.title, candidate, tokens);
      if (selected.length > 0 && candidateTokens > policy.maximumTokens) {
        break;
      }
      selected.push(normalizedTurns[cursor]);
      cursor += 1;
      if (candidateTokens >= policy.targetTokens) {
        break;
      }
    }

    chunks.push(combineChunks(fixture, selected, chunks.length, tokens));
    if (cursor >= normalizedTurns.length) {
      break;
    }

    let overlapStart = selected.length;
    let overlapTokens = 0;
    for (let index = selected.length - 1; index >= 0; index -= 1) {
      const turnTokens = selected[index].tokenCount;
      if (overlapTokens + turnTokens > policy.overlapTokens && overlapTokens > 0) {
        break;
      }
      overlapTokens += turnTokens;
      overlapStart = index;
    }
    start = Math.max(start + 1, cursor - (selected.length - overlapStart));
  }
  return chunks;
}

function splitTurn(
  fixture: ConversationRecallFixture,
  turn: ConversationTurn,
  maximumTokens: number,
  turnIndex: number,
  tokens: TokenCounter,
): readonly ConversationRecallChunk[] {
  const rendered = renderTurn(turn);
  if (tokens.count(`${fixture.conversation.title}\n${rendered}`) <= maximumTokens) {
    return [createChunk(fixture, turn.messages, turnIndex, tokens)];
  }

  const pieces = splitText(rendered, maximumTokens - tokens.count(fixture.conversation.title) - 8, tokens);
  return pieces.map((piece, pieceIndex) => {
    const base = createChunk(fixture, turn.messages, turnIndex * 100 + pieceIndex, tokens);
    const embeddingText = `Conversation: ${fixture.conversation.title}\n\n${piece}`;
    return {
      ...base,
      id: `${base.id}:part:${pieceIndex}`,
      body: piece,
      embeddingText,
      tokenCount: tokens.count(embeddingText),
    };
  });
}

export function splitText(text: string, maximumTokens: number, tokens: TokenCounter): readonly string[] {
  if (tokens.count(text) <= maximumTokens) {
    return [text];
  }
  for (const delimiter of ["\n\n", /(?<=[.!?])\s+/u]) {
    const pieces = text.split(delimiter);
    const packed = packPieces(pieces, typeof delimiter === "string" ? delimiter : " ", maximumTokens, tokens);
    if (packed.length > 1 && packed.every(piece => tokens.count(piece) <= maximumTokens)) {
      return packed;
    }
  }

  const result: string[] = [];
  let remaining = text;
  while (tokens.count(remaining) > maximumTokens) {
    const piece = tokens.truncate(remaining, maximumTokens);
    result.push(piece);
    remaining = remaining.slice(piece.length).trim();
  }
  if (remaining) {
    result.push(remaining);
  }
  return result;
}

function packPieces(
  pieces: readonly string[],
  separator: string,
  maximumTokens: number,
  tokens: TokenCounter,
): readonly string[] {
  const result: string[] = [];
  let current = "";
  for (const rawPiece of pieces) {
    const piece = rawPiece.trim();
    if (!piece) continue;
    const candidate = current ? `${current}${separator}${piece}` : piece;
    if (current && tokens.count(candidate) > maximumTokens) {
      result.push(current);
      current = piece;
    } else {
      current = candidate;
    }
  }
  if (current) result.push(current);
  return result;
}

function createChunk(
  fixture: ConversationRecallFixture,
  messages: readonly ExtractedConversationMessage[],
  index: number,
  tokens: TokenCounter,
): ConversationRecallChunk {
  const body = messages.map(renderRoleLabeledMessage).join("\n\n");
  const embeddingText = `Conversation: ${fixture.conversation.title}\n\n${body}`;
  return {
    id: `${fixture.conversation.id}:${messages[0].sequence}-${messages[messages.length - 1].sequence}:${index}`,
    conversationId: fixture.conversation.id,
    title: fixture.conversation.title,
    body,
    embeddingText,
    sourceMessageIds: messages.map(message => message.id),
    sourceContentHashes: Object.fromEntries(messages.map(message => [message.id, message.contentHash])),
    sourceSpans: messages.map(message => ({ messageId: message.id, startOffset: 0, endOffset: message.text.length })),
    roles: messages.map(message => message.role),
    startSequence: Math.min(...messages.map(message => message.sequence)),
    endSequence: Math.max(...messages.map(message => message.sequence)),
    timestamp: messages[messages.length - 1].timestamp,
    tokenCount: tokens.count(embeddingText),
    accessibleUserIds: [...fixture.accessibleUserIds],
  };
}

function renderTurn(turn: ConversationTurn): string {
  return turn.messages.map(renderRoleLabeledMessage).join("\n\n");
}

function countChunkWindow(title: string, chunks: readonly ConversationRecallChunk[], tokens: TokenCounter): number {
  return tokens.count(`Conversation: ${title}\n\n${chunks.map(chunk => chunk.body).join("\n\n")}`);
}

function combineChunks(
  fixture: ConversationRecallFixture,
  chunks: readonly ConversationRecallChunk[],
  index: number,
  tokens: TokenCounter,
): ConversationRecallChunk {
  const body = chunks.map(chunk => chunk.body).join("\n\n");
  const embeddingText = `Conversation: ${fixture.conversation.title}\n\n${body}`;
  return {
    id: `${fixture.conversation.id}:${chunks[0].startSequence}-${chunks[chunks.length - 1].endSequence}:${index}`,
    conversationId: fixture.conversation.id,
    title: fixture.conversation.title,
    body,
    embeddingText,
    sourceMessageIds: [...new Set(chunks.flatMap(chunk => chunk.sourceMessageIds))],
    sourceContentHashes: Object.assign({}, ...chunks.map(chunk => chunk.sourceContentHashes)),
    sourceSpans: [...new Map(chunks.flatMap(chunk => chunk.sourceSpans)
      .map(span => [`${span.messageId}:${span.startOffset}:${span.endOffset}`, span])).values()],
    roles: chunks.flatMap(chunk => chunk.roles),
    startSequence: Math.min(...chunks.map(chunk => chunk.startSequence)),
    endSequence: Math.max(...chunks.map(chunk => chunk.endSequence)),
    timestamp: new Date(Math.max(...chunks.map(chunk => chunk.timestamp.getTime()))),
    tokenCount: tokens.count(embeddingText),
    accessibleUserIds: [...fixture.accessibleUserIds],
  };
}
