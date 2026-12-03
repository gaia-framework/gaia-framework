import OpenAI from "openai";
import { ConfigService } from "@gaia-framework/config";
import { ConfigReader } from "@gaia-framework/config";
import { getBundledGaiaPromptTemplates } from "../../../src/core/infrastructure/prompts/GaiaPromptTemplateLoader.js";
import { TiktokenConversationRecallTokenCounter } from "../../../src/core/infrastructure/services/conversation-recall/TiktokenConversationRecallTokenCounter.js";
import { OpenAIConversationRecapGenerator } from "../../../src/core/infrastructure/ai/llm/providers/openai/responses/recap/OpenAIConversationRecapGenerator.js";
import { prepareConversationRecapEvidence, validateConversationRecap } from "../../../src/core/domain/services/conversation-recall/ConversationRecapPolicy.js";
import type { LoggerService } from "../../../src/core/domain/ports/services/LoggerService.js";
import type { MetricsService } from "../../../src/core/domain/ports/metrics/MetricsService.js";
import { conversationRecapLiveCases } from "./conversationRecapLiveCases.js";
import { parseConversationRecapEvalArgs } from "./ConversationRecapEvalCli.js";

const options = parseConversationRecapEvalArgs(process.argv.slice(2));
const apiKey = process.env.OPENAI_API_KEY?.trim();
if (!apiKey) throw new Error("OPENAI_API_KEY is required for the live conversation recap evaluation");
const tokens = new TiktokenConversationRecallTokenCounter();
const prompts = getBundledGaiaPromptTemplates();
const config = new ConfigService(new ConfigReader({ conversationRecall: { recap: { enabled: false, requestTimeoutMs: 60_000 } } }));
const logger = { info() {}, warn() {}, error() {}, debug() {} } as LoggerService;
const metrics = { incrementCounter() {}, recordHistogram() {}, addUpDownCounter() {}, setGauge() {} } as unknown as MetricsService;
const generator = new OpenAIConversationRecapGenerator(new OpenAI({ apiKey }), config, logger, metrics);
const cases = conversationRecapLiveCases.filter(item => (!options.caseId || item.id === options.caseId) && (options.split === "all" || item.split === options.split));
if (cases.length === 0) throw new Error("No conversation recap evaluation cases matched the supplied arguments");

let passed = 0;
let failed = 0;
for (let run = 1; run <= options.runs; run += 1) {
  for (const evalCase of cases) {
    const startedAt = Date.now();
    let safeProposal: unknown;
    try {
      const prepared = prepareConversationRecapEvidence({
        instructions: prompts.conversationRecapInstructions,
        focus: evalCase.focus,
        conversations: evalCase.conversations,
        maximumInputTokens: 24_000,
        tokens,
      });
      const generated = await generator.generate({
        modelId: options.model,
        instructions: prompts.conversationRecapInstructions,
        evidence: prepared.serialized,
        maximumOutputTokens: 4_000,
      });
      const result = validateConversationRecap({ envelope: generated.envelope, evidence: prepared.conversations, coverage: prepared.coverage, maximumOutputTokens: 4_000, tokens });
      safeProposal = { claims: result.claims, conflicts: result.conflicts, coverage: result.coverage };
      score(evalCase, result);
      passed += 1;
      console.log(`PASS run=${run} case=${evalCase.id} latencyMs=${Date.now() - startedAt} inputTokens=${generated.inputTokens ?? prepared.inputTokens} outputTokens=${generated.outputTokens ?? "unknown"}`);
      if (options.verbose) console.log(JSON.stringify({ claims: result.claims, conflicts: result.conflicts, coverage: result.coverage }, null, 2));
    } catch (error) {
      failed += 1;
      console.error(`FAIL run=${run} case=${evalCase.id} latencyMs=${Date.now() - startedAt} reason=${error instanceof Error ? error.message : "unknown"}`);
      if (options.verbose && safeProposal) console.error(JSON.stringify(safeProposal, null, 2));
    }
  }
}
console.log(`Conversation recap eval: passed=${passed} failed=${failed} total=${passed + failed}`);
if (failed > 0) process.exitCode = 1;

function score(evalCase: (typeof conversationRecapLiveCases)[number], result: ReturnType<typeof validateConversationRecap>): void {
  const rendered = [...result.claims, ...result.conflicts].map(item => item.text).join("\n");
  const renderedClaims = result.claims.map(item => item.text).join("\n");
  const citationIds = new Set([...result.claims, ...result.conflicts].flatMap(item => item.citations.map(citation => citation.messageId)));
  if (evalCase.expectNoClaims && (result.claims.length > 0 || result.conflicts.length > 0)) throw new Error("expected no recap items");
  for (const value of evalCase.expectedTextIncludes ?? []) if (!rendered.toLowerCase().includes(value.toLowerCase())) throw new Error(`missing expected text: ${value}`);
  for (const value of evalCase.forbiddenTextIncludes ?? []) if (renderedClaims.toLowerCase().includes(value.toLowerCase())) throw new Error(`included forbidden claim: ${value}`);
  for (const id of evalCase.requiredCitationIds ?? []) if (!citationIds.has(id)) throw new Error(`missing required citation: ${id}`);
  if (evalCase.expectConflict && result.conflicts.length === 0) throw new Error("expected a cited conflict");
}
