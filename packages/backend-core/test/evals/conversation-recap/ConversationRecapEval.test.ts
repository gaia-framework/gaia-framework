import { ZodError } from "zod";
import { ConversationRecapValidationError } from "../../../src/core/domain/models/conversation-recall/ConversationRecap.js";
import { expect } from "chai";
import { hashConversationRecallText } from "../../../src/core/domain/services/conversation-recall/ConversationRecallPolicy.js";
import { validateConversationRecap } from "./ConversationRecapValidator.js";
import type { ConversationRecapSourceConversation } from "./ConversationRecapEvalTypes.js";
import { ConversationRecapOutputSchema } from "./ConversationRecapOutputSchema.js";
import { parseConversationRecapEvalArgs } from "./ConversationRecapEvalCli.js";

const countTokens = (text: string) => text.split(/\s+/u).filter(Boolean).length;
const tokens = { count: countTokens, truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" ") };
const now = new Date("2026-01-01T00:00:00Z");
const message = (conversationId: string, messageId: string, sequence: number, role: "user" | "assistant", text: string) => ({
  messageId, conversationId, sequence, role, text, createdAt: now, contentHash: hashConversationRecallText(text),
});
const evidence: ConversationRecapSourceConversation[] = [
  {
    conversationId: "c1", title: "Queue decision", createdAt: now, lastActivityAt: now,
    messages: [message("c1", "m1", 1, "user", "Use Redis for the queue"), message("c1", "m2", 2, "assistant", "Redis was selected")],
  },
  {
    conversationId: "c2", title: "Local correction", createdAt: now, lastActivityAt: now,
    messages: [message("c2", "m3", 1, "user", "Correction: use memory queues for local development")],
  },
];
const coverage = evidence.map(item => ({
  conversationId: item.conversationId,
  status: "complete" as const,
  includedSequenceRanges: [{ startSequence: 1, endSequence: item.messages.at(-1)!.sequence }],
  omittedMessageCount: 0,
  excerptedMessageCount: 0,
}));

describe("Conversation recap evaluation contract", () => {
  it("rejects eval flags with missing or flag-shaped values", () => {
    for (const flag of ["--runs", "--case", "--split", "--model"]) {
      expect(() => parseConversationRecapEvalArgs([flag])).to.throw(`${flag} requires a value`);
      expect(() => parseConversationRecapEvalArgs([flag, "--verbose"])).to.throw(`${flag} requires a value`);
    }
  });

  it("parses valid eval options", () => {
    expect(parseConversationRecapEvalArgs([
      "--runs", "3", "--case", "accepted-decision", "--split", "development", "--model", "openai/gpt-5.6-terra", "--verbose",
    ])).to.deep.equal({
      runs: 3,
      caseId: "accepted-decision",
      split: "development",
      model: "openai/gpt-5.6-terra",
      verbose: true,
    });
  });

  it("accepts exact grounded claims and correction conflicts", () => {
    const result = validateConversationRecap({
      envelope: {
        claims: [{ text: "Redis was selected.", citations: [{ messageId: "m2", quote: "Redis was selected" }] }],
        conflicts: [{
          text: "Local development later changed queue strategy.",
          citations: [
            { messageId: "m1", quote: "Use Redis" },
            { messageId: "m3", quote: "use memory queues for local development" },
          ],
        }],
      },
      evidence,
      coverage,
      maximumOutputTokens: 200,
      tokens,
    });
    expect(result.claims[0].citations[0]).to.include({ messageId: "m2", conversationId: "c1" });
    expect(result.conflicts[0].citations).to.have.length(2);
  });

  it("rejects fabricated quotes, unknown IDs, duplicates, and one-source conflicts", () => {
    const invalid = [
      { claims: [{ text: "Claim", citations: [{ messageId: "m1", quote: "fabricated" }] }], conflicts: [] },
      { claims: [{ text: "Claim", citations: [{ messageId: "missing", quote: "Use Redis" }] }], conflicts: [] },
      { claims: [{ text: "Claim", citations: [{ messageId: "m1", quote: "Use Redis" }, { messageId: "m1", quote: "the queue" }] }], conflicts: [] },
      { claims: [], conflicts: [{ text: "Conflict", citations: [{ messageId: "m1", quote: "Use Redis" }] }] },
    ];
    for (const envelope of invalid) {
      expect(() => validateConversationRecap({ envelope: envelope as never, evidence, coverage, maximumOutputTokens: 200, tokens })).to.throw(ConversationRecapValidationError);
    }
  });

  it("rejects unknown fields and output budget overflow", () => {
    expect(() => ConversationRecapOutputSchema.parse({ claims: [{ text: "x", citations: [{ messageId: "m1", quote: "Use Redis" }], extra: true }], conflicts: [] })).to.throw(ZodError);
    expect(() => validateConversationRecap({
      envelope: { claims: [{ text: "A long grounded claim", citations: [{ messageId: "m1", quote: "Use Redis" }] }], conflicts: [] },
      evidence,
      coverage,
      maximumOutputTokens: 1,
      tokens,
    })).to.throw("token budget");
  });

  it("rejects credential-shaped canonical evidence even if cited exactly", () => {
    const sensitiveText = "api_key=sk-examplecredential123456789";
    const sensitive = [{ ...evidence[0], messages: [message("c1", "secret", 3, "user", sensitiveText)] }];
    expect(() => validateConversationRecap({
      envelope: { claims: [{ text: "Secret", citations: [{ messageId: "secret", quote: sensitiveText }] }], conflicts: [] },
      evidence: sensitive,
      coverage: [{ ...coverage[0], includedSequenceRanges: [{ startSequence: 3, endSequence: 3 }] }],
      maximumOutputTokens: 100,
      tokens,
    })).to.throw("excluded evidence");
  });
});
