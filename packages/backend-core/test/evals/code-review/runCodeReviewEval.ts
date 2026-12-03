import type { Message } from "../../../src/core/domain/models/messages/Message.js";
import type { AgentInvocationService } from "../../../src/core/application/services/agents/AgentInvocationService.js";
import { LLMCodeReviewAgent } from "../../../src/modules/code-review/infrastructure/ai/LLMCodeReviewAgent.js";
import type { ProposedCodeReviewFinding } from "../../../src/modules/code-review/domain/models/CodeReviewFinding.js";
import { codeReviewEvalCases } from "./CodeReviewEvalCases.js";
import { TiktokenCodeReviewTokenCounter } from "../../../src/modules/code-review/infrastructure/ai/TiktokenCodeReviewTokenCounter.js";
import { scoreCodeReviewEvalCase } from "./CodeReviewEvalScorer.js";
import { validateCodeReviewFindings } from "../../../src/modules/code-review/domain/services/CodeReviewFindingValidator.js";
import { createCanonicalEvalEvidence } from "./CodeReviewEvalEvidence.js";
import {
  createCodeReviewEvalResponsesTarget,
  validateCodeReviewEvalModel,
} from "./CodeReviewEvalResponsesClient.js";
import {
  assertCompleteCodeReviewEvalResponse,
  buildCodeReviewEvalResponseRequest,
} from "./CodeReviewEvalResponsePolicy.js";

const args = parseArgs(process.argv.slice(2));
const target = createCodeReviewEvalResponsesTarget(args.model);
const { client } = target;
let inputTokens = 0;
let outputTokens = 0;
const invocations: AgentInvocationService = {
  async invoke(request): Promise<Message> {
    const response = await client.responses.create(
      buildCodeReviewEvalResponseRequest(request, target),
      { signal: request.abortSignal },
    );
    inputTokens += response.usage?.input_tokens ?? 0;
    outputTokens += response.usage?.output_tokens ?? 0;
    assertCompleteCodeReviewEvalResponse(request.requireCompleteOutput, response);
    if (args.verbose) console.log(`SYNTHETIC_MODEL_OUTPUT ${response.output_text}`);
    return {
      role: "assistant",
      content: [{ type: "text", text: response.output_text }],
    };
  },
};
const agent = new LLMCodeReviewAgent(invocations, new TiktokenCodeReviewTokenCounter());
const selected = codeReviewEvalCases.filter(item => !args.caseId || item.id === args.caseId);
if (selected.length === 0) throw new Error("No code-review evaluation case matched --case");

let passed = 0;
let failed = 0;
for (let run = 1; run <= args.runs; run += 1) {
  for (const evalCase of selected) {
    const startedAt = Date.now();
    try {
      const files = createCanonicalEvalEvidence(evalCase.files);
      const request = {
        serviceUserId: "code-review-eval-service",
        model: args.model,
        pullRequestTitle: `Synthetic case ${evalCase.id}`,
        pullRequestBody: "Synthetic, non-personal code-review evaluation evidence.",
        changedFilePaths: files.map(file => file.path),
        files,
        maximumAttempts: 2,
        maximumOutputTokens: 4_000,
      } as const;
      const proposed = await agent.review(request);
      const structurallyValid = validateCodeReviewFindings(proposed.findings, files, 100);
      const findings: ProposedCodeReviewFinding[] = [];
      for (const finding of structurallyValid) {
        if (await agent.verify(request, finding)) findings.push(finding);
      }
      scoreCodeReviewEvalCase(evalCase, findings);
      passed += 1;
      console.log(`PASS run=${run} case=${evalCase.id} findings=${findings.length} latencyMs=${Date.now() - startedAt}`);
      if (args.verbose) console.log(JSON.stringify(findings, null, 2));
    } catch (error) {
      failed += 1;
      console.error(`FAIL run=${run} case=${evalCase.id} latencyMs=${Date.now() - startedAt} reason=${error instanceof Error ? error.message : "unknown"}`);
    }
  }
}
console.log(`Code-review eval: passed=${passed} failed=${failed} total=${passed + failed} inputTokens=${inputTokens} outputTokens=${outputTokens}`);
if (failed > 0) process.exitCode = 1;

function parseArgs(values: readonly string[]): { model: string; runs: number; caseId?: string; verbose: boolean } {
  let model = "openai/gpt-6-astra";
  let runs = 1;
  let caseId: string | undefined;
  let verbose = false;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === "--model") model = requiredValue(values, ++index, value);
    else if (value === "--runs") runs = Number(requiredValue(values, ++index, value));
    else if (value === "--case") caseId = requiredValue(values, ++index, value);
    else if (value === "--verbose") verbose = true;
    else throw new Error(`Unknown argument ${value}`);
  }
  validateCodeReviewEvalModel(model);
  if (![1, 3].includes(runs)) throw new Error("--runs must be 1 or 3");
  return { model, runs, caseId, verbose };
}

function requiredValue(values: readonly string[], index: number, flag: string): string {
  const value = values[index];
  if (!value) throw new Error(`${flag} requires a value`);
  return value;
}
