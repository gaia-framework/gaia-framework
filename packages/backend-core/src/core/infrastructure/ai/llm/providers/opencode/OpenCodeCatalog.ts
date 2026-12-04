import { inject, injectable } from "inversify";
import { z } from "zod";
import type { ConfigService } from "@gaia-framework/config";
import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import type { ReasoningEffort } from "../../../../../domain/models/llms/LLMSettings.js";
import { classifyAIExecutionFailure, createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import CoreTypes from "../../../../di/types.js";

const CONFIG = "ai.llm.providers.opencode";
const CATALOG_URL = "https://opencode.ai/inference/v1/models";
const CACHE_MS = 60_000;
const knownEfforts = new Set<ReasoningEffort>(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const modelId = z.string().regex(/^[\w@][\w@.+:-]*(?:\/[\w@][\w@.+:-]*)*$/u);
const tokenLimit = z.number().int().positive();
const textPrice = z.object({ price: z.number().nonnegative() });

const chatModel = z.object({
  id: modelId,
  type: z.literal("chat"),
  name: z.string().optional(),
  canonical_id: z.string().nullish(),
  modalities: z.object({ input: z.array(z.string()), output: z.array(z.string()) }),
  cost: z.object({ text: z.object({ input: textPrice, output: textPrice }) }),
  limit: z.object({ context: tokenLimit, input: tokenLimit.optional(), output: tokenLimit }),
  capabilities: z.object({
    tools: z.object({ supported: z.boolean().optional() }).optional(),
    reasoning: z.object({ supported: z.boolean().optional(), effort: z.array(z.string()).optional() }).optional(),
    temperature: z.boolean().optional(),
    top_p: z.boolean().optional(),
    structured_output: z.boolean().optional(),
  }).optional(),
  api: z.object({
    "chat-completions": z.object({
      compatibility: z.object({ reasoning_field: z.string().optional(), max_tokens_field: z.string().optional() }).optional(),
    }).optional(),
  }).optional(),
});

export interface OpenCodeModelInfo extends LLMInfo {
  inference: {
    temperature: boolean;
    topP: boolean;
    structuredOutput: boolean;
    imageMimeTypes: readonly string[];
    reasoningField?: "reasoning" | "reasoning_content";
    maxTokensField?: "max_tokens" | "max_completion_tokens";
  };
}

function mapModel(row: z.infer<typeof chatModel>, routes: ReadonlySet<string>): OpenCodeModelInfo {
  const vendor = row.canonical_id?.includes("/") ? row.canonical_id.split("/")[0] : undefined;
  const qualified = vendor && modelId.safeParse(vendor).success && !row.id.includes("/") ? vendor + "/" + row.id : row.id;
  // A gateway can publish both a short alias and an explicitly qualified route.
  const route = qualified !== row.id && routes.has(qualified) ? row.id : qualified;
  const capabilities = row.capabilities;
  const supportsReasoning = capabilities?.reasoning?.supported === true;
  const efforts = capabilities?.reasoning?.effort?.filter((effort): effort is ReasoningEffort => knownEfforts.has(effort as ReasoningEffort));
  const imageMimeTypes = row.modalities.input.filter(type => type.startsWith("image/"));
  const compatibility = row.api?.["chat-completions"]?.compatibility;
  const reasoningField = compatibility?.reasoning_field;
  const maxTokensField = compatibility?.max_tokens_field;
  // GAIA reserves output from this window. A lower upstream input cap must also constrain admission.
  const context = Math.min(row.limit.context, row.limit.input ?? row.limit.context);
  return {
    id: "opencode/" + route, providerModel: row.id, displayName: row.name || row.id, provider: "OpenCode", type: "llm",
    supportsTools: capabilities?.tools?.supported === true, supportsInstructions: true, supportsReasoning,
    ...(supportsReasoning && efforts?.length ? { supportedReasoningEfforts: efforts } : {}),
    inputModalities: imageMimeTypes.length ? ["text", "image"] : ["text"], outputModalities: ["text"],
    maxContextLength: context, maxOutputTokens: row.limit.output,
    defaultSettings: { maxTokens: Math.min(4096, row.limit.output, Math.max(1, Math.floor(context / 4))) },
    inference: {
      temperature: capabilities?.temperature === true, topP: capabilities?.top_p === true,
      structuredOutput: capabilities?.structured_output === true, imageMimeTypes,
      ...(reasoningField === "reasoning" || reasoningField === "reasoning_content" ? { reasoningField } : {}),
      ...(maxTokensField === "max_tokens" || maxTokensField === "max_completion_tokens" ? { maxTokensField } : {}),
    },
  };
}

@injectable()
export class OpenCodeCatalog {
  private cached?: { expiresAt: number; models: Map<string, OpenCodeModelInfo> };
  private loading?: Promise<Map<string, OpenCodeModelInfo>>;
  private readonly apiKey?: string;

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {
    this.apiKey = config.getOptionalString(CONFIG + ".apiKey")?.trim();
  }

  async getModels(): Promise<LLMInfo[]> {
    const models = await this.models();
    return Array.from(models.values(), ({ inference: _inference, ...model }) => model);
  }

  async getModelInfo(id: string): Promise<OpenCodeModelInfo | undefined> {
    if (!id.startsWith("opencode/")) return undefined;
    return (await this.models()).get(id);
  }

  getCachedModelInfo(id: string): OpenCodeModelInfo | undefined {
    if (this.cached && this.cached.expiresAt > Date.now()) return this.cached.models.get(id);
    return undefined;
  }

  private async models(): Promise<Map<string, OpenCodeModelInfo>> {
    if (!this.apiKey || !this.config.getBoolean(CONFIG + ".enabled")) return new Map();
    if (this.cached && this.cached.expiresAt > Date.now()) return this.cached.models;
    this.loading ??= this.load(this.apiKey).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async load(key: string): Promise<Map<string, OpenCodeModelInfo>> {
    const signal = AbortSignal.timeout(this.config.getNumber(CONFIG + ".requestTimeoutMs"));
    try {
      const response = await fetch(CATALOG_URL, {
        headers: { Authorization: "Bearer " + key, Accept: "application/json" },
        redirect: "error", signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) throw createAIExecutionFailure("provider_authentication_failed");
        if (response.status === 403) throw createAIExecutionFailure("provider_access_denied");
        throw classifyAIExecutionFailure({ status: response.status });
      }
      const { data } = z.object({ data: z.array(z.unknown()) }).parse(await response.json());
      const rows = data.flatMap(item => {
        const result = chatModel.safeParse(item);
        if (!result.success) return [];
        const row = result.data;
        if (!row.modalities.input.includes("text") || !row.modalities.output.includes("text")) return [];
        // OpenCode restricts free-tier chat to its own clients, including free models without a "-free" suffix.
        if (row.id.endsWith("-free") || (row.cost.text.input.price === 0 && row.cost.text.output.price === 0)) return [];
        return [row];
      });
      const routes = new Set(rows.map(row => row.id));
      const models = new Map<string, OpenCodeModelInfo>();
      for (const row of rows) {
        const model = mapModel(row, routes);
        models.set(model.id, model);
      }
      this.cached = { models, expiresAt: Date.now() + CACHE_MS };
      return models;
    } catch (error) {
      if (signal.aborted) throw createAIExecutionFailure("provider_timeout");
      throw createAIExecutionFailure(classifyAIExecutionFailure(error).code);
    }
  }
}
