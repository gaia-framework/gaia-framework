import { expect } from "chai";
import type { Conversation } from "../../models/conversation/Conversation.js";
import type { Message } from "../../models/messages/Message.js";
import {
  buildConversationRecallChunks,
  combineConversationRecallEmbeddingChunks,
  containsSensitiveConversationRecallText,
  extractConversationRecallMessages,
  fuseConversationRecallRanks,
  isWithinConversationRecallDateRange,
  normalizeConversationRecallDateRange,
  parseConversationRecallInstant,
  renderConversationRecallSourceSpans,
  resolveConversationRecallRebuildSequence,
  sanitizeConversationRecallTitle,
} from "./ConversationRecallPolicy.js";

const conversation = { id: "conversation-1", title: "Deployment notes", userId: "user-1", model: "model" } as Conversation & { id: string };
const tokens = {
  count: (text: string) => text.split(/\s+/u).filter(Boolean).length,
  truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" "),
};

function message(id: string, sequence: number, role: Message["role"], text: string, type = "text"): Message {
  return {
    id,
    sequence,
    conversationId: conversation.id,
    role,
    timestamp: new Date(`2026-01-01T00:00:${String(sequence).padStart(2, "0")}Z`),
    content: [{ type, text } as Message["content"][number]],
  };
}

describe("ConversationRecallPolicy", () => {
  it("normalizes inclusive timezone-aware date ranges", () => {
    const dateFrom = parseConversationRecallInstant("2026-07-15T00:00:00-04:00", "dateFrom");
    const dateTo = parseConversationRecallInstant("2026-07-15T23:59:59.999-04:00", "dateTo");
    const range = normalizeConversationRecallDateRange({ dateFrom, dateTo });

    expect(range?.dateFrom?.toISOString()).to.equal("2026-07-15T04:00:00.000Z");
    expect(isWithinConversationRecallDateRange(new Date(dateFrom.getTime()), range)).to.equal(true);
    expect(isWithinConversationRecallDateRange(new Date(dateTo.getTime()), range)).to.equal(true);
    expect(isWithinConversationRecallDateRange(new Date("2026-07-16T04:00:00.000Z"), range)).to.equal(false);

    const oneSided = normalizeConversationRecallDateRange({ dateFrom });

    expect(oneSided?.dateFrom?.toISOString()).to.equal("2026-07-15T04:00:00.000Z");
    expect(oneSided?.dateTo).to.be.undefined;

    const equal = normalizeConversationRecallDateRange({ dateFrom, dateTo: dateFrom });

    expect(isWithinConversationRecallDateRange(new Date(dateFrom.getTime()), equal)).to.equal(true);
    expect(normalizeConversationRecallDateRange({})).to.be.undefined;
  });

  it("rejects timezone-free, invalid, and reversed date ranges", () => {
    expect(() => parseConversationRecallInstant("2026-07-15", "dateFrom")).to.throw("timezone-aware");
    expect(() => parseConversationRecallInstant("2026-07-15T99:00:00Z", "dateFrom")).to.throw("timezone-aware");
    expect(() => parseConversationRecallInstant("2026-02-30T00:00:00Z", "dateFrom")).to.throw("timezone-aware");
    expect(() => normalizeConversationRecallDateRange({ dateFrom: new Date("invalid") })).to.throw("valid date");
    expect(() => normalizeConversationRecallDateRange({
      dateFrom: new Date("2026-07-16T00:00:00Z"),
      dateTo: new Date("2026-07-15T00:00:00Z"),
    })).to.throw("dateFrom must not be after dateTo");
  });

  it("extracts only canonical user and final assistant text and excludes credentials", () => {
    const extracted = extractConversationRecallMessages({
      conversation,
      messages: [
        message("user", 1, "user", "Use deployment.yaml"),
        message("reasoning", 2, "assistant", "private thought", "reasoning_text"),
        message("assistant", 3, "assistant", "The deployment succeeded"),
        message("system", 4, "system", "do not index"),
        message("secret", 5, "user", "api_key = sk-examplecredential123456789"),
      ],
    });

    expect(extracted.map(item => item.id)).to.deep.equal(["user", "assistant"]);
    expect(containsSensitiveConversationRecallText("This is not a secret topic")).to.equal(false);
    expect(sanitizeConversationRecallTitle("api_key=sk-examplecredential123456789")).to.equal("Conversation");
  });

  it("includes eligible Workspace-derived conversation text under the normal recall rules", () => {
    const googleAnswer = message("google-answer", 2, "assistant", "Mailbox-derived private summary");
    // Metadata from an earlier, unreleased candidate is not an access restriction.
    const legacyText = { type: 'text' as const, text: 'Mailbox-derived private summary', sourcePolicy: 'google_workspace' };
    googleAnswer.content = [legacyText];
    const googleToolMessages = ["gmail_read_message", "google_drive_read"].map((functionName, index) => {
      const item = message(`google-tool-${index}`, index + 3, "assistant", "Private result alongside invocation");
      item.content.push({
        type: "tool_invocation", toolInvocationId: `invocation-${index}`,
        toolId: index === 0 ? "gmail" : "google_drive", functionName, status: "completed"
      });

      return item;
    });
    const messages = [message("user", 1, "user", "Ordinary user request"), googleAnswer,
    ...googleToolMessages, message("assistant", 5, "assistant", "Ordinary assistant answer")];

    const extracted = extractConversationRecallMessages({ conversation, messages });
    const chunks = buildConversationRecallChunks({ conversation, messages, tokens });

    const expectedIds = ['user', 'google-answer', 'google-tool-0', 'google-tool-1', 'assistant'];

    expect(extracted.map(item => item.id)).to.deep.equal(expectedIds);
    expect(chunks.map(chunk => chunk.body).join("\n")).to.contain("Mailbox-derived private summary");
    expect(chunks.flatMap(chunk => chunk.sources).map(source => source.messageId)).to.deep.equal(expectedIds);
    const toolOnly = message('raw-tool-only', 6, 'assistant', '');
    toolOnly.content = [{
      type: 'tool_invocation',
      toolInvocationId: 'raw-only',
      toolId: 'gmail',
      functionName: 'gmail_read_message',
      status: 'completed'
    }];

    expect(extractConversationRecallMessages({ conversation, messages: [toolOnly] })).to.deep.equal([]);
  });

  it("keeps shorthand turns attached to their preceding context within hard token limits", () => {
    const chunks = buildConversationRecallChunks({
      conversation,
      messages: [
        message("u1", 1, "user", "Deploy the backend using the blue slot"),
        message("a1", 2, "assistant", "The blue slot deployment completed"),
        message("u2", 3, "user", "again"),
        message("a2", 4, "assistant", "The blue slot deployment completed again"),
      ],
      tokens,
      policy: { targetTokens: 30, maximumTokens: 40, overlapTokens: 10, maximumTurns: 8 },
    });

    expect(chunks).to.have.length(1);
    expect(chunks[0].body).to.contain("User: again");
    expect(chunks[0].body).to.contain("blue slot");
    expect(chunks[0].tokenCount).to.be.at.most(40);
  });

  it("tracks exact source spans for facts near the end of an oversized message", () => {
    const longAnswer = `${Array.from({ length: 5_000 }, (_, index) => `filler${index}`).join(" ")}\n\nThe Redis hostname was redis-primary.`;
    const chunks = buildConversationRecallChunks({
      conversation,
      messages: [message("u1", 1, "user", "Explain the deployment"), message("a1", 2, "assistant", longAnswer)],
      tokens,
      policy: { targetTokens: 600, maximumTokens: 900, overlapTokens: 150, maximumTurns: 8 },
    });

    const matching = chunks.find(chunk => chunk.body.includes("redis-primary"));

    expect(matching).to.not.be.undefined;
    const assistantSpan = matching!.sources.find(source => source.messageId === "a1" && source.text.includes("redis-primary"));

    expect(assistantSpan?.startOffset).to.be.greaterThan(0);
    expect(longAnswer.slice(assistantSpan!.startOffset, assistantSpan!.endOffset)).to.equal(assistantSpan!.text);
    expect(renderConversationRecallSourceSpans(matching!.sources)).to.equal(matching!.body);
    expect(chunks.every(chunk => chunk.tokenCount <= 900)).to.equal(true);
  });

  it("never places source-span boundaries inside UTF-16 surrogate pairs", () => {
    const text = Array.from({ length: 100 }, (_, index) => `section ${index} 🚀`).join(" ");
    const chunks = buildConversationRecallChunks({
      conversation,
      messages: [message("emoji", 1, "assistant", text)],
      tokens,
      policy: { targetTokens: 12, maximumTokens: 16, overlapTokens: 4, maximumTurns: 8 },
    });

    for (const span of chunks.flatMap(chunk => chunk.sources)) {
      expect(text.slice(span.startOffset, span.endOffset)).to.equal(span.text);
      const startPrevious = text.charCodeAt(span.startOffset - 1);
      const startCurrent = text.charCodeAt(span.startOffset);
      const endPrevious = text.charCodeAt(span.endOffset - 1);
      const endCurrent = text.charCodeAt(span.endOffset);

      expect(startPrevious >= 0xd800 && startPrevious <= 0xdbff && startCurrent >= 0xdc00 && startCurrent <= 0xdfff).to.equal(false);
      expect(endPrevious >= 0xd800 && endPrevious <= 0xdbff && endCurrent >= 0xdc00 && endCurrent <= 0xdfff).to.equal(false);
    }
  });

  it("normalizes embedding centroids and fuses modality ranks deterministically", () => {
    const vector = combineConversationRecallEmbeddingChunks([
      { text: "one", embedding: [1, 0], chunkIndex: 0 },
      { text: "two", embedding: [1, 0], chunkIndex: 1 },
    ]);

    expect(vector[0]).to.equal(1);
    expect(vector[1]).to.equal(0);

    const first = {
      ...buildConversationRecallChunks({ conversation, messages: [message("u1", 1, "user", "alpha")], tokens })[0],
      chunkerVersion: 1,
      projectionSchemaVersion: 1,
      extractionPolicyVersion: 1,
      createdAt: new Date()
    };
    const second = { ...first, id: "second", timestamp: new Date(first.timestamp.getTime() - 1) };
    const fused = fuseConversationRecallRanks(
      [{ chunk: first, rank: 1, score: 1, source: "lexical" }],
      [{ chunk: second, rank: 1, score: 1, source: "semantic" }, { chunk: first, rank: 2, score: 0.9, source: "semantic" }],
      2,
    );

    expect(fused.map(candidate => candidate.chunk.id)).to.deep.equal([first.id, second.id]);
  });

  it("backs edits up one overlap boundary and rebuilds fully for policy changes", () => {
    const active = [
      { startSequence: 1, endSequence: 4 },
      { startSequence: 3, endSequence: 8 },
      { startSequence: 7, endSequence: 12 },
    ];

    expect(resolveConversationRecallRebuildSequence({ dirtyFromSequence: 9, activeChunks: active, fullRebuildRequired: false })).to.equal(3);
    expect(resolveConversationRecallRebuildSequence({ dirtyFromSequence: 9, activeChunks: active, fullRebuildRequired: true })).to.equal(1);
  });
});
