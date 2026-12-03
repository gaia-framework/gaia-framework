import { zodTextFormat } from "openai/helpers/zod";
import OpenAI from "openai";
import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { ConversationRecapGenerator } from "../../../../../../../application/ports/conversation-recall/ConversationRecapGenerator.js";
import type {
  ConversationRecapEnvelope,
  ConversationRecapGeneratorInput,
  ConversationRecapGeneratorOutput,
} from "../../../../../../../domain/models/conversation-recall/ConversationRecap.js";
import {
  ConversationRecapGenerationError,
  ConversationRecapInvalidOutputError,
} from "../../../../../../../domain/models/conversation-recall/ConversationRecap.js";
import type { MetricsService } from "../../../../../../../domain/ports/metrics/MetricsService.js";
import type { LoggerService } from "../../../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../../../di/types.js";
import { requireOpenAIModelInfo } from "../../OpenAIConfig.js";
import { ConversationRecapOutputSchema } from "./ConversationRecapOutputSchema.js";

@injectable()
export class OpenAIConversationRecapGenerator implements ConversationRecapGenerator {
  constructor(
    @inject(CoreTypes.OpenAI) private readonly client: OpenAI,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metrics: MetricsService,
  ) {
    if (this.enabled()) this.validateConfiguration();
  }

  validateConfiguration(): void {
    const info = requireOpenAIModelInfo(this.modelId());
    if (info.api !== "responses" || info.supportsStructuredOutputs !== true) {
      throw new Error(`Conversation recap model ${info.id} must support OpenAI Responses Structured Outputs`);
    }
  }

  async generate(input: ConversationRecapGeneratorInput): Promise<ConversationRecapGeneratorOutput> {
    const model = requireOpenAIModelInfo(input.modelId);
    if (model.api !== "responses" || model.supportsStructuredOutputs !== true) throw new ConversationRecapGenerationError();
    const startedAt = Date.now();
    try {
      const output = await this.request(model.providerModel, input);
      this.recordUsage(startedAt, output.inputTokens, output.outputTokens);
      return output;
    } catch (error) {
      if (this.isStructuredOutputFailure(error)) {
        this.metrics.incrementCounter("gaia.conversation_recap.invalid_structured_output");
        throw new ConversationRecapInvalidOutputError();
      }
      this.metrics.incrementCounter("gaia.conversation_recap.provider_failures", 1, { category: this.errorCategory(error) });
      this.logger.warn("Conversation recap provider call failed", { reason: this.errorCategory(error) });
      throw new ConversationRecapGenerationError();
    }
  }

  private async request(model: string, input: ConversationRecapGeneratorInput): Promise<{
    envelope: ConversationRecapEnvelope;
    inputTokens?: number;
    outputTokens?: number;
  }> {
    const instructions = input.correction ? `${input.instructions}\n\nCorrection for this retry: ${input.correction}` : input.instructions;
    const response = await this.client.responses.parse({
      model,
      instructions,
      input: input.evidence,
      reasoning: { effort: "medium" },
      text: { format: zodTextFormat(ConversationRecapOutputSchema, "conversation_recap") },
      max_output_tokens: input.maximumOutputTokens,
      store: false,
    }, {
      timeout: this.positiveInteger("conversationRecall.recap.requestTimeoutMs", 60_000),
      maxRetries: 2,
    });
    if (!response.output_parsed) {
      const refused = response.output.some(item => item.type === "message" && item.content.some(content => content.type === "refusal"));
      if (refused) this.metrics.incrementCounter("gaia.conversation_recap.refusals");
      throw refused ? new ConversationRecapGenerationError() : new ConversationRecapInvalidOutputError();
    }
    return {
      envelope: response.output_parsed,
      inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens,
    };
  }

  private isStructuredOutputFailure(error: unknown): boolean {
    if (error instanceof ConversationRecapInvalidOutputError) return true;
    if (error instanceof ConversationRecapGenerationError) return false;
    if (error instanceof SyntaxError) return true;
    return error instanceof Error && (error.name === "ZodError" || /parse|schema|structured output/iu.test(error.message));
  }

  private errorCategory(error: unknown): string {
    if (error instanceof OpenAI.APIUserAbortError) return "cancelled";
    if (error instanceof OpenAI.APIConnectionTimeoutError) return "timeout";
    if (error instanceof OpenAI.RateLimitError) return "rate_limit";
    if (error instanceof OpenAI.APIError) return `http_${error.status ?? "unknown"}`;
    if (error instanceof ConversationRecapGenerationError) return "generation";
    return error instanceof Error ? error.name : "unknown";
  }

  private recordUsage(startedAt: number, inputTokens: number | undefined, outputTokens: number | undefined): void {
    this.metrics.recordHistogram("gaia.conversation_recap.provider_duration_ms", Date.now() - startedAt);
    if (inputTokens !== undefined) this.metrics.recordHistogram("gaia.conversation_recap.provider_input_tokens", inputTokens);
    if (outputTokens !== undefined) this.metrics.recordHistogram("gaia.conversation_recap.provider_output_tokens", outputTokens);
  }

  private enabled(): boolean {
    return this.config.getOptionalBoolean("conversationRecall.recap.enabled") ?? false;
  }

  private modelId(): string {
    return this.config.getOptionalString("conversationRecall.recap.model") ?? "openai/gpt-6-astra";
  }

  private positiveInteger(key: string, fallback: number): number {
    const value = this.config.getOptionalNumber(key);
    return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }
}
