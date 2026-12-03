import { inject, injectable } from "inversify";
import { z } from "zod";
import type { AgentInvocationService } from "../../../../core/application/services/agents/AgentInvocationService.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type {
  CodeReviewReportGenerationRequest,
  CodeReviewReportGenerator,
  CodeReviewReportSource,
} from "../../application/ports/CodeReviewReportGenerator.js";
import type { CodeReviewTokenCounter } from "../../application/ports/CodeReviewTokenCounter.js";
import type { CodeReviewPromptBundle } from "../../application/ports/CodeReviewPromptBundle.js";
import {
  CODE_REVIEW_REPORT_VERSION,
  MAXIMUM_CODE_REVIEW_CHANGE_CHARACTERS,
  MAXIMUM_CODE_REVIEW_CHANGES,
  MAXIMUM_CODE_REVIEW_OVERVIEW_CHARACTERS,
  MINIMUM_CODE_REVIEW_CHANGES,
} from "../../domain/models/CodeReviewResult.js";
import { CodeReviewTypes } from "../di/types.js";
import { parseCodeReviewJson } from "./parseCodeReviewJson.js";
import { getBundledCodeReviewPromptBundle } from "./CodeReviewPromptBundleLoader.js";
import { createCodeReviewStructuredInput } from "./CodeReviewStructuredInput.js";

const ReportSchema = z.object({
  overview: z.string().trim().min(1).max(MAXIMUM_CODE_REVIEW_OVERVIEW_CHARACTERS),
  changes: z.array(z.string().trim().min(1).max(MAXIMUM_CODE_REVIEW_CHANGE_CHARACTERS))
    .min(MINIMUM_CODE_REVIEW_CHANGES)
    .max(MAXIMUM_CODE_REVIEW_CHANGES),
}).strict();

@injectable()
export class LLMCodeReviewReportGenerator implements CodeReviewReportGenerator {
  constructor(
    @inject(SharedTypes.AgentInvocationService)
    private readonly invocations: AgentInvocationService,
    @inject(CodeReviewTypes.CodeReviewTokenCounter)
    private readonly tokens: CodeReviewTokenCounter,
    @inject(CodeReviewTypes.CodeReviewPromptBundle)
    private readonly prompts: CodeReviewPromptBundle = getBundledCodeReviewPromptBundle(),
  ) {}

  estimateInputTokens(sources: readonly CodeReviewReportSource[], model: string): number {
    return this.tokens.count(this.prompts.reportInstructions, model)
      + this.tokens.count(createCodeReviewStructuredInput(JSON.stringify({ sources })), model);
  }

  async generate(request: CodeReviewReportGenerationRequest) {
    const input = createCodeReviewStructuredInput(JSON.stringify({ sources: request.sources }));
    let lastError: unknown;
    for (let attempt = 0; attempt < request.maximumAttempts; attempt += 1) {
      const response = await this.invocations.invoke({
        userId: request.serviceUserId,
        model: request.model,
        instructions: attempt === 0
          ? this.prompts.reportInstructions
          : `${this.prompts.reportInstructions}\nThe previous response was invalid. Return only valid JSON with one to twelve non-blank string entries in changes.`,
        input,
        settings: { maxTokens: request.maximumOutputTokens, reasoningEffort: "medium" },
        abortSignal: request.abortSignal,
        outputFormat: "json_object",
        requireCompleteOutput: true,
      });
      try {
        const text = response.content
          .filter(item => item.type === "text")
          .map(item => item.type === "text" ? item.text : "")
          .join("\n")
          .trim();
        const parsed = ReportSchema.parse(parseCodeReviewJson(text));
        return Object.freeze({
          overview: parsed.overview.trim(),
          changes: Object.freeze(parsed.changes.map(change => change.trim())),
          version: CODE_REVIEW_REPORT_VERSION,
        });
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error("Code-review report generator returned invalid structured output", { cause: lastError });
  }
}
