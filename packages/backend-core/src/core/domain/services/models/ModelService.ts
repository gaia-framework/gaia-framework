import { LLMInfo } from "../../models/llms/LLMInfo.js";
import type { LLMProvider } from "../../ports/ai/llm/LLMProvider.js";
import type { ResolvedRunExecutionSettings } from "../../models/runs/RunExecutionSettings.js";
import type { LLMSettings } from "../../models/llms/LLMSettings.js";

/** Reserve a quarter of the window, up to 4K tokens, absent a selected output size. */
export function defaultOutputReservation(window: number): number {
  return Math.min(4_096, Math.max(1, Math.floor(window / 4)));
}

const DEFAULT_OUTPUT_TOKENS = 8_192;
const UNKNOWN_MODEL_CONTEXT_LENGTH = 32_768;

type BudgetProvider = Pick<LLMProvider, "resolveRequestSettings" | "estimateContextWindow">;

export function estimateModelContextWindow(provider: BudgetProvider | undefined, modelId: string): number {
  const estimate = provider?.estimateContextWindow?.(modelId);

  return estimate !== undefined && Number.isSafeInteger(estimate) && estimate > 0
    ? estimate : UNKNOWN_MODEL_CONTEXT_LENGTH;
}

/** Disabling summaries on a versioned Run does not lift its operator window. */
export function admissionContextWindow(execution?: ResolvedRunExecutionSettings): number | undefined {
  const disabled = execution?.version === 1 && execution.context?.mode === "disabled";

  return execution?.defaultContextBudget || disabled ? execution?.context?.contextWindowTokens : undefined;
}

interface OutputBudget {
  contextWindowTokens?: number;
  fallbackOutputTokens?: number;
}

/** Only reduce implicit allowances. A user-selected limit is validated rather than silently rewritten. */
export function accountedOutputTokens(model?: LLMInfo, settings?: LLMSettings | null, budget: OutputBudget = {}): number {
  if (settings?.maxTokens != null) return settings.maxTokens;

  const fallback = budget.fallbackOutputTokens ?? DEFAULT_OUTPUT_TOKENS;
  const preferred = model?.defaultSettings?.maxTokens ?? model?.maxOutputTokens ?? fallback;
  const window = budget.contextWindowTokens === undefined
    ? model?.maxContextLength ?? UNKNOWN_MODEL_CONTEXT_LENGTH
    : Math.min(model?.maxContextLength ?? Infinity, budget.contextWindowTokens);

  // Some providers report the entire context as possible output. Preserve enough space
  // for input and compaction, including when an operator supplies a smaller window.
  if (window - preferred < defaultOutputReservation(window)) {
    return Math.min(fallback, Math.max(1, Math.floor(window / 4)));
  }

  return preferred;
}

/** Admission, the usage ledger and the physical request must agree on one output limit. */
export function resolveModelRequestSettings(
  provider: BudgetProvider | undefined,
  modelId: string,
  model: LLMInfo | undefined,
  settings?: LLMSettings | null,
  budget: OutputBudget = {},
): LLMSettings & { maxTokens: number } {
  const contextWindowTokens = budget.contextWindowTokens ?? model?.maxContextLength
    ?? estimateModelContextWindow(provider, modelId);
  const maxTokens = accountedOutputTokens(model, settings, { ...budget, contextWindowTokens });

  // Without catalog metadata, let the provider recover its own defaults from the model ID.
  const proposed = model ? { ...settings, maxTokens } : settings;
  const effective = provider?.resolveRequestSettings?.(modelId, proposed) ?? proposed;

  return { ...effective, maxTokens: effective?.maxTokens ?? maxTokens };
}

export interface ModelService {
  readonly fallbackOutputTokens?: number;
  getModels(): Promise<Array<LLMInfo>>;
  /** Uses the existing selected-provider catalog cache for per-model capabilities. */
  getModelInfo?(model: string): Promise<LLMInfo | undefined>;
  getDefaultModel(): string;
  isValidModel(model: string): Promise<boolean>;
  resolveModel(model?: string | null): Promise<string>;
  validateSettings?(model: string, settings?: LLMSettings): Promise<void>;
  getMaxTokensForModel(
    model: string, requestedMaxOutputTokens?: number, contextWindowTokens?: number, automaticSettings?: LLMSettings,
  ): Promise<number>;
}
