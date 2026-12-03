import { expect } from "chai";
import type { ContentItem } from "../../../src/core/domain/models/messages/Message.js";
import {
  buildConversationRecallChunks,
  groupConversationTurns,
  splitText,
  TiktokenCounter,
} from "./ConversationChunker.js";
import { extractFinalText, extractSearchableConversationMessages } from "./ConversationTextExtractor.js";
import { ConversationRecallLexicalIndex, buildFtsQuery } from "./ConversationRecallLexicalIndex.js";
import {
  ConversationRecallSemanticIndex,
  cosineSimilarity,
  validateAndNormalizeEmbedding,
  type ConversationRecallEmbeddingClient,
} from "./ConversationRecallSemanticIndex.js";
import { fuseConversationRecallRanks, suppressCoveredConversationRanges } from "./ConversationRecallRanker.js";
import { hydrateConversationRecallResults } from "./ConversationRecallHydrator.js";
import { isConversationRecallAcceptanceMet, scoreConversationRecall } from "./ConversationRecallScorer.js";
import { conversationRecallEvalCorpus, conversationRecallEvalUsers } from "./conversationRecallEvalCorpus.js";
import { conversationRecallEvalCases } from "./conversationRecallEvalCases.js";
import { parseConversationRecallCliOptions } from "./ConversationRecallCli.js";
import type {
  ConversationRecallCaseResult,
  ConversationRecallChunk,
  ConversationRecallFixture,
  RankedConversationRecallChunk,
} from "./ConversationRecallEvalTypes.js";

describe("Conversation Recall evaluation harness", () => {
  const tokens = new TiktokenCounter();

  after(() => tokens.close());

  describe("canonical fixtures and extraction", () => {
    it("commits a multi-user corpus with at least 18 conversations and 120 messages", () => {
      expect(conversationRecallEvalCorpus.length).to.be.at.least(18);
      expect(conversationRecallEvalCorpus.flatMap(item => item.messages).length).to.be.within(120, 200);
      expect(new Set(conversationRecallEvalCorpus.flatMap(item => item.accessibleUserIds)).size).to.be.greaterThan(1);
      expect(conversationRecallEvalCases.filter(item => item.split === "development")).to.have.length.at.least(24);
      expect(conversationRecallEvalCases.filter(item => item.split === "holdout")).to.have.length.at.least(12);
    });

    it("indexes only user and final assistant text", () => {
      const shared = requireFixture("conv-shared-security");
      const extracted = extractSearchableConversationMessages(shared);
      const rendered = extracted.map(message => message.text).join("\n");
      expect(rendered).to.include("Access must be checked");
      expect(rendered).not.to.include("PRIVATE_REASONING_SENTINEL");
      expect(rendered).not.to.include("INTERMEDIATE_SENTINEL");
      expect(rendered).not.to.include("SEARCH_SENTINEL");
      expect(rendered).not.to.include("TOOL_RESULT_SENTINEL");
      expect(rendered).not.to.include("MEDIA_SENTINEL");
    });

    it("ignores system, reasoning, intermediate, tool, and media-only content", () => {
      const content: ContentItem[] = [
        { type: "reasoning_text", text: "reasoning" },
        { type: "intermediate_text", text: "intermediate" },
        { type: "tool_invocation", toolInvocationId: "1", toolId: "x", functionName: "x", status: "completed" },
        { type: "image", mediaId: "image-fixture" },
        { type: "text", text: " final answer " },
      ];
      expect(extractFinalText(content)).to.equal("final answer");
    });

    it("does not create projections for deleted conversations", () => {
      expect(extractSearchableConversationMessages(requireFixture("conv-deleted-fixture"))).to.deep.equal([]);
    });
  });

  describe("turn and token-aware chunking", () => {
    it("groups each user message with following assistant messages", () => {
      const turns = groupConversationTurns(extractSearchableConversationMessages(requireFixture("conv-arduino-serial")));
      expect(turns).to.have.length(4);
      expect(turns.map(turn => turn.messages.map(message => message.role))).to.deep.equal([
        ["user", "assistant"], ["user", "assistant"], ["user", "assistant"], ["user", "assistant"],
      ]);
    });

    it("keeps repeated shorthand attached to preceding context in window chunks", () => {
      const chunks = buildConversationRecallChunks([requireFixture("conv-arduino-serial")], "window-600", tokens);
      const again = chunks.find(chunk => chunk.body.includes("User: again"));
      expect(again?.body).to.include("COM7");
      expect(again?.startSequence).to.be.lessThan(5);
    });

    it("overlaps complete trailing turns when a conversation crosses the window boundary", () => {
      const chunks = buildConversationRecallChunks([requireFixture("conv-long-context")], "window-600", tokens);
      expect(chunks.length).to.be.greaterThan(1);
      const sharedMessageIds = chunks[0].sourceMessageIds.filter(id => chunks[1].sourceMessageIds.includes(id));
      expect(sharedMessageIds.length).to.be.greaterThan(0);
      expect(sharedMessageIds.every(id => id.startsWith("conv-long-context-message-"))).to.equal(true);
    });

    it("honors every configured maximum token ceiling", () => {
      for (const strategy of ["turn", "window-600", "window-800"] as const) {
        const chunks = buildConversationRecallChunks(conversationRecallEvalCorpus, strategy, tokens);
        const maximum = strategy === "window-600" ? 900 : 1100;
        expect(Math.max(...chunks.map(chunk => chunk.tokenCount))).to.be.at.most(maximum);
      }
    });

    it("splits at paragraphs, sentences, and finally tokens without exceeding the bound", () => {
      const paragraphText = `${"alpha ".repeat(30)}\n\n${"beta ".repeat(30)}`;
      const sentenceText = "First sentence has useful context. Second sentence has different context. Third sentence closes it.";
      const tokenText = "unbroken".repeat(300);
      for (const text of [paragraphText, sentenceText, tokenText]) {
        const pieces = splitText(text, 8, tokens);
        expect(pieces.length).to.be.greaterThan(1);
        expect(pieces.every(piece => tokens.count(piece) <= 8)).to.equal(true);
      }
    });

    it("preserves source IDs, roles, sequence ranges, and deterministic ordering", () => {
      const first = buildConversationRecallChunks(conversationRecallEvalCorpus, "turn", tokens);
      const second = buildConversationRecallChunks(conversationRecallEvalCorpus, "turn", tokens);
      expect(first).to.deep.equal(second);
      expect(first.every(chunk => chunk.sourceMessageIds.length === chunk.roles.length)).to.equal(true);
      expect(first.every(chunk => chunk.startSequence <= chunk.endSequence)).to.equal(true);
    });

    it("hydrates the matching source span instead of the beginning of one oversized message", () => {
      const fixture = requireFixture("conv-oversized-single-message");
      const chunks = buildConversationRecallChunks([fixture], "window-600", tokens);
      const matching = chunks.find(chunk => chunk.body.includes("edge-cache-77"));
      expect(matching).to.not.be.undefined;
      const hydrated = hydrateConversationRecallResults(
        [rank(matching!, 1, "hybrid")],
        [fixture],
        conversationRecallEvalUsers.alpha,
        tokens,
      );
      expect(hydrated[0].messages.some(message => message.text.includes("edge-cache-77"))).to.equal(true);
      expect(hydrated[0].messages.some(message => message.text.startsWith("extended incident timeline"))).to.equal(false);
    });
  });

  describe("lexical, semantic, and hybrid retrieval", () => {
    it("builds safe FTS queries and finds exact identifiers", () => {
      expect(buildFtsQuery("ZX-MOTOR-8842")).to.equal('"zx" OR "motor" OR "8842"');
      const chunks = buildConversationRecallChunks(conversationRecallEvalCorpus, "turn", tokens);
      const index = new ConversationRecallLexicalIndex(chunks);
      try {
        const beta = index.search("ZX-MOTOR-8842", conversationRecallEvalUsers.beta, 5);
        expect(beta[0]?.chunk.conversationId).to.equal("conv-beta-private");
        const alpha = index.search("ZX-MOTOR-8842", conversationRecallEvalUsers.alpha, 5);
        expect(alpha.map(item => item.chunk.conversationId)).not.to.include("conv-beta-private");
      } finally {
        index.close();
      }
    });

    it("filters inaccessible candidates before lexical ranking", () => {
      const chunks = buildConversationRecallChunks(conversationRecallEvalCorpus, "message", tokens);
      const index = new ConversationRecallLexicalIndex(chunks);
      try {
        expect(index.search("beta-gantry-secret", conversationRecallEvalUsers.alpha, 10, {
          conversationId: "conv-beta-private",
        })).to.deep.equal([]);
      } finally {
        index.close();
      }
    });

    it("calculates exact cosine similarity and validates vectors", () => {
      expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).to.be.closeTo(1, 1e-12);
      expect(cosineSimilarity([1, 0], [0, 1])).to.be.closeTo(0, 1e-12);
      expect(validateAndNormalizeEmbedding([3, 4], 2)).to.deep.equal([0.6, 0.8]);
      expect(() => validateAndNormalizeEmbedding([1, Number.NaN])).to.throw("non-finite");
    });

    it("deduplicates semantic chunk and query embedding calls", async () => {
      const fixture = requireFixture("conv-model-default");
      const chunks = buildConversationRecallChunks([fixture], "turn", tokens);
      const client = new DeterministicEmbeddingClient();
      const index = new ConversationRecallSemanticIndex(chunks, client);
      await index.build();
      await index.build();
      await index.prepareQueries(["Terra default", "Terra default"]);
      await index.search("Terra default", conversationRecallEvalUsers.alpha, 5, -1);
      await index.search("Terra default", conversationRecallEvalUsers.alpha, 5, -1);
      expect(client.textCounts.get("Terra default")).to.equal(1);
      expect([...client.textCounts.values()].every(count => count === 1)).to.equal(true);
    });

    it("uses modality-specific ranks and reciprocal-rank fusion", () => {
      const [first, second] = buildConversationRecallChunks([requireFixture("conv-model-default")], "turn", tokens);
      const lexical = [rank(first, 1, "lexical"), rank(second, 2, "lexical")];
      const semantic = [rank(second, 1, "semantic")];
      const fused = fuseConversationRecallRanks(lexical, semantic, 5);
      expect(fused[0].chunk.id).to.equal(second.id);
      expect(fused[0].source).to.equal("hybrid");
    });

    it("keeps distinct adjacent ranges separate instead of expanding one result", () => {
      const chunks = buildConversationRecallChunks([requireFixture("conv-arduino-serial")], "turn", tokens);
      const merged = suppressCoveredConversationRanges([
        rank(chunks[0], 1, "hybrid"), rank(chunks[1], 2, "hybrid"),
      ], tokens);
      expect(merged).to.have.length(2);
      expect(merged.map(item => [item.chunk.startSequence, item.chunk.endSequence])).to.deep.equal([[1, 2], [3, 4]]);
    });
  });

  describe("canonical hydration, budgets, and scoring", () => {
    it("rechecks authorization and canonical source hashes", () => {
      const fixture = requireFixture("conv-model-default");
      const [chunk] = buildConversationRecallChunks([fixture], "turn", tokens);
      expect(hydrateConversationRecallResults([rank(chunk, 1, "hybrid")], [fixture], "not-authorized", tokens)).to.deep.equal([]);

      const stale: ConversationRecallChunk = {
        ...chunk,
        sourceContentHashes: { ...chunk.sourceContentHashes, [chunk.sourceMessageIds[0]]: "stale" },
      };
      const hydrated = hydrateConversationRecallResults([rank(stale, 1, "hybrid")], [fixture], conversationRecallEvalUsers.alpha, tokens);
      expect(hydrated[0].messages.some(message => message.id === chunk.sourceMessageIds[0])).to.equal(false);
    });

    it("returns canonical role-labeled messages within excerpt and total budgets", () => {
      const chunks = buildConversationRecallChunks(conversationRecallEvalCorpus, "window-800", tokens);
      const ranked = chunks
        .filter(chunk => chunk.accessibleUserIds.includes(conversationRecallEvalUsers.alpha))
        .slice(0, 10)
        .map((chunk, index) => rank(chunk, index + 1, "hybrid"));
      const hydrated = hydrateConversationRecallResults(ranked, conversationRecallEvalCorpus, conversationRecallEvalUsers.alpha, tokens);
      expect(hydrated.length).to.be.at.most(5);
      expect(hydrated.reduce((sum, item) => sum + item.tokenCount, 0)).to.be.at.most(4000);
      expect(hydrated.every(item => item.excerptTokenCount <= 1000)).to.equal(true);
      expect(hydrated.flatMap(item => item.messages).every(message => message.role === "user" || message.role === "assistant")).to.equal(true);
    });

    it("scores expected windows, forbidden results, no-match errors, and budget violations deterministically", () => {
      const evalCase = conversationRecallEvalCases[0];
      const fixture = requireFixture(evalCase.expectedSources[0].conversationId);
      const chunk = buildConversationRecallChunks([fixture], "turn", tokens)
        .find(item => item.startSequence <= evalCase.expectedSources[0].endSequence
          && item.endSequence >= evalCase.expectedSources[0].startSequence)!;
      const hydrated = hydrateConversationRecallResults([rank(chunk, 1, "hybrid")], [fixture], evalCase.userId, tokens);
      const result: ConversationRecallCaseResult = {
        evalCase,
        rankedChunks: [rank(chunk, 1, "hybrid")],
        hydratedResults: hydrated,
        latencyMs: 1,
      };
      const metrics = scoreConversationRecall([result], [chunk], 1);
      expect(metrics).to.include({ caseCount: 1, recallAt1: 1, recallAt5: 1, forbiddenResultCount: 0 });

      const noMatchMetrics = scoreConversationRecall([{
        ...result,
        evalCase: {
          ...evalCase,
          id: "no-match",
          expectedSources: [],
          expectNoResults: true,
        },
        rankedChunks: [],
        hydratedResults: [],
      }], [chunk], 1);
      expect(noMatchMetrics).to.include({
        recallAt1: 0,
        recallAt5: 0,
        criticalRecallAt5: 0,
        noMatchFalsePositiveCount: 0,
      });
      expect(isConversationRecallAcceptanceMet(noMatchMetrics)).to.equal(false);
    });
  });

  describe("CLI validation", () => {
    it("accepts the documented options", () => {
      const parsed = parseConversationRecallCliOptions([
        "--model", "openai/text-embedding-3-small",
        "--strategy", "window-600",
        "--mode", "hybrid",
        "--split", "holdout",
        "--threshold", "0.4",
        "--verbose",
      ]);
      expect(parsed).to.include({ model: "openai/text-embedding-3-small", split: "holdout", threshold: 0.4, verbose: true });
      expect(parsed.strategies).to.deep.equal(["window-600"]);
      expect(parsed.modes).to.deep.equal(["hybrid"]);
    });

    it("rejects unsupported models, modes, strategies, thresholds, and unknown arguments", () => {
      expect(() => parseConversationRecallCliOptions(["--model", "openai/text-embedding-3-large"])).to.throw("Only");
      expect(() => parseConversationRecallCliOptions(["--strategy", "random"])).to.throw("Invalid strategy");
      expect(() => parseConversationRecallCliOptions(["--mode", "random"])).to.throw("Invalid mode");
      expect(() => parseConversationRecallCliOptions(["--threshold", "2"])).to.throw("between -1 and 1");
      expect(() => parseConversationRecallCliOptions(["--wat"])).to.throw("Unknown argument");
    });
  });
});

class DeterministicEmbeddingClient implements ConversationRecallEmbeddingClient {
  readonly textCounts = new Map<string, number>();

  async embed(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
    return texts.map(text => {
      this.textCounts.set(text, (this.textCounts.get(text) ?? 0) + 1);
      const lower = text.toLowerCase();
      return validateAndNormalizeEmbedding([
        countOccurrences(lower, "terra") + 1,
        countOccurrences(lower, "model") + 1,
        countOccurrences(lower, "default") + 1,
      ]);
    });
  }
}

function requireFixture(conversationId: string): ConversationRecallFixture {
  const fixture = conversationRecallEvalCorpus.find(item => item.conversation.id === conversationId);
  if (!fixture) throw new Error(`Missing fixture ${conversationId}`);
  return fixture;
}

function rank(
  chunk: ConversationRecallChunk,
  rankValue: number,
  source: RankedConversationRecallChunk["source"],
): RankedConversationRecallChunk {
  return { chunk, rank: rankValue, score: 1 / rankValue, source };
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}
