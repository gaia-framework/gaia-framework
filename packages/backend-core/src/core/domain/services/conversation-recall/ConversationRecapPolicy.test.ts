import { expect } from "chai";
import { hashConversationRecallText } from "./ConversationRecallPolicy.js";
import {
  normalizeConversationRecapFocus,
  prepareConversationRecapEvidence,
  validateConversationRecap,
} from "./ConversationRecapPolicy.js";
import type { ConversationRecapSourceConversation } from "../../models/conversation-recall/ConversationRecap.js";

const now = new Date("2026-01-01T00:00:00Z");
const tokens = {
  count: (text: string) => text.split(/\s+/u).filter(Boolean).length,
  truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" "),
};

function conversation(id: string, count: number, activityOffset = 0): ConversationRecapSourceConversation {
  const messages = Array.from({ length: count }, (_, index) => {
    const text = `message ${index + 1} ${Array.from({ length: 16 }, () => `detail-${index + 1}`).join(" ")}`;
    return {
      messageId: `${id}-m${index + 1}`,
      conversationId: id,
      sequence: index + 1,
      role: index % 2 === 0 ? "user" as const : "assistant" as const,
      text,
      createdAt: new Date(now.getTime() + index),
      contentHash: hashConversationRecallText(text),
    };
  });
  return { conversationId: id, title: `Conversation ${id}`, createdAt: now, lastActivityAt: new Date(now.getTime() + activityOffset), messages };
}

describe("ConversationRecapPolicy", () => {
  it("normalizes focus and rejects blank, oversized, and controlled input", () => {
    expect(normalizeConversationRecapFocus("  Redis\r\nqueues  ")).to.equal("Redis\nqueues");
    expect(() => normalizeConversationRecapFocus("  ")).to.throw("blank");
    expect(() => normalizeConversationRecapFocus("x".repeat(513))).to.throw("512");
    expect(() => normalizeConversationRecapFocus("bad\u0000focus")).to.throw("control");
  });

  it("keeps complete evidence when it fits and does not mutate inputs", () => {
    const source = conversation("c1", 3);
    const snapshot = JSON.stringify(source);
    const result = prepareConversationRecapEvidence({ instructions: "Policy", conversations: [source], maximumInputTokens: 1_000, tokens });
    expect(result.truncated).to.equal(false);
    expect(result.coverage[0]).to.include({ status: "complete", omittedMessageCount: 0 });
    expect(JSON.stringify(source)).to.equal(snapshot);
  });

  it("allocates opening and recent evidence fairly under a bounded budget", () => {
    const first = conversation("c1", 20);
    const second = conversation("c2", 20, 10);
    const result = prepareConversationRecapEvidence({ instructions: "Policy", conversations: [first, second], maximumInputTokens: 260, tokens });
    expect(result.truncated).to.equal(true);
    expect(result.inputTokens).to.be.at.most(260);
    for (const selected of result.conversations) {
      expect(selected.messages.length).to.be.greaterThan(0);
      expect(selected.messages.some(message => message.sequence === 1)).to.equal(true);
      expect(selected.messages.some(message => message.sequence >= 19)).to.equal(true);
    }
    expect(result.coverage.every(item => item.status === "partial")).to.equal(true);
  });

  it("validates exact quotes and conflict evidence", () => {
    const source = conversation("c1", 2);
    const firstQuote = source.messages[0].text.slice(0, 20);
    const secondQuote = source.messages[1].text.slice(0, 20);
    const result = validateConversationRecap({
      envelope: {
        claims: [{ text: "A grounded point", citations: [{ messageId: source.messages[0].messageId, quote: firstQuote }] }],
        conflicts: [{ text: "A changed point", citations: [
          { messageId: source.messages[0].messageId, quote: firstQuote },
          { messageId: source.messages[1].messageId, quote: secondQuote },
        ] }],
      },
      evidence: [source],
      coverage: [{ conversationId: "c1", status: "complete", includedSequenceRanges: [{ startSequence: 1, endSequence: 2 }], omittedMessageCount: 0, excerptedMessageCount: 0 }],
      maximumOutputTokens: 500,
      tokens,
    });
    expect(result.claims[0].citations[0].conversationTitle).to.equal("Conversation c1");
    expect(() => validateConversationRecap({
      envelope: { claims: [{ text: "Bad", citations: [{ messageId: source.messages[0].messageId, quote: "not present" }] }], conflicts: [] },
      evidence: [source], coverage: result.coverage, maximumOutputTokens: 500, tokens,
    })).to.throw("does not match");
  });
});
