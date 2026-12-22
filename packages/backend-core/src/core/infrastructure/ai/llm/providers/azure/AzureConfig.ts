import { trimTrailingSlashes } from "../../../../../../shared/utils/trimSlashes.js";
import { ConfigService } from "@gaia-framework/config";
import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { getGpt6ResponsesModelProfile, getOpenAIModelCapabilities } from "../openai/OpenAIModelCapabilities.js";
import { getAnthropicReasoningEfforts } from "../anthropic/AnthropicModelCapabilities.js";

export type AzureSupportedApi = "responses" | "messages" | "chat_completions";

export type AzureModelDefaultSettings = NonNullable<LLMInfo["defaultSettings"]>;

export interface AzureAIModelInfo extends LLMInfo {
  /** Internal policy identity, independent of the actual deployment name. */
  baseModel?: string;
  samplingParameters?: "without_reasoning" | "never";
  supportsStructuredOutputs?: boolean;
  supportedApis?: AzureSupportedApi[];
  api?: AzureSupportedApi;
}

export interface AzureModelTemplate {
  capabilities?: Pick<AzureAIModelInfo,
    "supportsInstructions" | "supportsReasoning" | "supportedReasoningEfforts" |
    "inputModalities" | "outputModalities" | "supportsStructuredOutputs" | "samplingParameters">;
  key: string;
  baseModel: string;
  displayName: string;
  supportsTools?: boolean;
  supportedApis?: AzureSupportedApi[];
  maxContextLength?: number;
  /** When input is independently limited, deployment overrides can only narrow the model's limits. */
  maxInputTokens?: number;
  maxOutputTokens?: number;
  defaultSettings?: AzureModelDefaultSettings;
}

export interface AzureDeploymentConfig {
  connection?: string;

  /**
   * Which built-in template to use.
   * Defaults to the deployment map key.
   */
  template?: string;

  /**
   * Actual Azure deployment name.
   * Defaults to the deployment map key.
   */
  deploymentName?: string;

  /**
   * Whether this deployment should be exposed.
   * Defaults to true.
   */
  enabled?: boolean;

  /**
   * Optional per-deployment overrides.
   */
  displayName?: string;
  supportsTools?: boolean;
  supportedApis?: AzureSupportedApi[];
  api?: AzureSupportedApi;
  maxContextLength?: number;
  maxOutputTokens?: number;
  defaultSettings?: AzureModelDefaultSettings;
}

/**
 * YAML shape:
 *
 * ai:
 *   llm:
 *     providers:
 *       azure:
 *         deployments:
 *           gpt-5.4: {}
 *           claude-sonnet-5-6: {}
 *           claude-opus-5-6:
 *             deploymentName: my-opus-deployment
 *           gpt-5.4-safe:
 *             template: gpt-5.4
 *             deploymentName: corp-gpt54-safe
 *             displayName: GPT-5.4 Safe (Azure)
 */
export type AzureDeploymentMap = Record<string, AzureDeploymentConfig | null>;

export function resolveAzureModelApi(model: AzureAIModelInfo): AzureSupportedApi {
  const supportedApis = model.supportedApis ?? [];

  if (model.api) {
    if (!supportedApis.includes(model.api)) {
      throw new Error(`Azure model ${model.id} selects API ${model.api}, but supports: ${supportedApis.join(', ')}`);
    }

    return model.api;
  }
  if (supportedApis.length === 1) {
    return supportedApis[0];
  }

  if (supportedApis.includes('responses'))
    return 'responses';
  if (supportedApis.includes('chat_completions'))
    return 'chat_completions';
  if (supportedApis.includes('messages'))
    return 'messages';

  throw new Error(`Azure model ${model.id} does not declare a supported API`);
}

const AZURE_PROVIDER = "Azure";
const AZURE_MODEL_TYPE = "llm";

function createGpt6ResponsesTemplate(baseModel: string, displayName: string): AzureModelTemplate {
  const { supportsTools, maxContextLength, maxOutputTokens, ...capabilities } = getGpt6ResponsesModelProfile();

  return {
    key: baseModel,
    baseModel,
    displayName,
    supportsTools,
    supportedApis: ["responses"],
    maxContextLength,
    maxOutputTokens,
    capabilities: { ...capabilities, ...getOpenAIModelCapabilities(baseModel) },
  };
}

export const azureModelTemplates: Record<string, AzureModelTemplate> = {
  "claude-opus-5-6": createAdaptiveClaudeTemplate("claude-opus-5-6", "Claude Opus 5.6 (Azure)"),
  "claude-sonnet-5-6": createAdaptiveClaudeTemplate("claude-sonnet-5-6", "Claude Sonnet 5.6 (Azure)"),
  "claude-opus-5-5": createAdaptiveClaudeTemplate("claude-opus-5-5", "Claude Opus 5.5 (Azure)"),
  "claude-sonnet-5-5": createAdaptiveClaudeTemplate("claude-sonnet-5-5", "Claude Sonnet 5.5 (Azure)"),
  "claude-haiku-5-5": createAdaptiveClaudeTemplate("claude-haiku-5-5", "Claude Haiku 5.5 (Azure)"),
  "claude-fable-5-2": createAdaptiveClaudeTemplate("claude-fable-5-2", "Claude Fable 5.2 (Azure)"),
  "claude-fable-5-1": createAdaptiveClaudeTemplate("claude-fable-5-1", "Claude Fable 5.1 (Azure)"),
  "claude-sonnet-5": createAdaptiveClaudeTemplate("claude-sonnet-5", "Claude Sonnet 5 (Azure)"),
  "claude-opus-5": createAdaptiveClaudeTemplate("claude-opus-5", "Claude Opus 5 (Azure)"),
  "claude-fable-5": createAdaptiveClaudeTemplate("claude-fable-5", "Claude Fable 5 (Azure)"),
  "claude-opus-4-8": createAdaptiveClaudeTemplate("claude-opus-4-8", "Claude Opus 4.8 (Azure)"),
  "claude-opus-4-7": createAdaptiveClaudeTemplate("claude-opus-4-7", "Claude Opus 4.7 (Azure)"),
  "claude-opus-4-6": createAdaptiveClaudeTemplate("claude-opus-4-6", "Claude Opus 4.6 (Azure)"),
  "claude-sonnet-4-6": createAdaptiveClaudeTemplate("claude-sonnet-4-6", "Claude Sonnet 4.6 (Azure)"),
  "gpt-6.3-astra": {
    ...createGpt6ResponsesTemplate("gpt-6.3-astra", "GPT-6.3 Astra (Azure)"),
    maxInputTokens: 922_000,
  },
  "gpt-6.2-astra": createGpt6ResponsesTemplate("gpt-6.2-astra", "GPT-6.2 Astra (Azure)"),
  "gpt-6.2-sol": createGpt6ResponsesTemplate("gpt-6.2-sol", "GPT-6.2 Sol (Azure)"),
  "gpt-6.1-sol": createGpt6ResponsesTemplate("gpt-6.1-sol", "GPT-6.1 Sol (Azure)"),
  "gpt-5.6-luna": {
    key: "gpt-5.6-luna",
    baseModel: "gpt-5.6-luna",
    displayName: "GPT-5.6 Luna (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
    maxContextLength: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: {
      supportsInstructions: true,
      supportsReasoning: true,
      supportedReasoningEfforts: getOpenAIModelCapabilities("gpt-5.6-luna").supportedReasoningEfforts,
      supportsStructuredOutputs: true,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
    },
  },
  "gpt-6-astra": {
    key: "gpt-6-astra",
    baseModel: "gpt-6-astra",
    displayName: "GPT-6 Astra (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
    maxContextLength: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: {
      supportsInstructions: true,
      supportsReasoning: true,
      supportedReasoningEfforts: getOpenAIModelCapabilities("gpt-6-astra").supportedReasoningEfforts,
      supportsStructuredOutputs: true,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
    },
  },
  "gpt-6-sol": createGpt6ResponsesTemplate("gpt-6-sol", "GPT-6 Sol (Azure)"),
  "gpt-6-luna": createGpt6ResponsesTemplate("gpt-6-luna", "GPT-6 Luna (Azure)"),
  "gpt-4o": {
    key: "gpt-4o",
    baseModel: "gpt-4o",
    maxContextLength: 128_000,
    maxOutputTokens: 16_384,
    displayName: "GPT 4o (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
    defaultSettings: {
      // Version 2024-05-13 stops at 4,096. A deployment can specify the higher limit for a newer version.
      maxTokens: 4_096,
      temperature: 0.7,
    },
  },
  "gpt-5.1": {
    key: "gpt-5.1",
    baseModel: "gpt-5.1",
    maxContextLength: 400_000,
    maxOutputTokens: 128_000,
    displayName: "GPT-5.1 (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
  },
  "Phi-4-mini-reasoning": {
    key: "Phi-4-mini-reasoning",
    baseModel: "Phi-4-mini-reasoning",
    maxContextLength: 128_000,
    maxOutputTokens: 128_000,
    displayName: "Phi 4 Mini Reasoning (Azure)",
    supportedApis: ["chat_completions"],
  },
  "gpt-5.1-codex": {
    key: "gpt-5.1-codex",
    baseModel: "gpt-5.1-codex",
    maxContextLength: 400_000,
    maxOutputTokens: 128_000,
    displayName: "GPT-5.1 Codex (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
  },
  "gpt-5.1-codex-max": {
    key: "gpt-5.1-codex-max",
    baseModel: "gpt-5.1-codex-max",
    maxContextLength: 400_000,
    maxOutputTokens: 128_000,
    displayName: "GPT-5.1 Codex Max (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
  },
  "gpt-5.2": {
    key: "gpt-5.2",
    baseModel: "gpt-5.2",
    maxContextLength: 400_000,
    maxOutputTokens: 128_000,
    displayName: "GPT-5.2 (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
  },
  "gpt-5.4": {
    key: "gpt-5.4",
    baseModel: "gpt-5.4",
    maxContextLength: 1_050_000,
    maxOutputTokens: 128_000,
    displayName: "GPT-5.4 (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
  },
  "gpt-5.4-pro": {
    key: "gpt-5.4-pro",
    baseModel: "gpt-5.4-pro",
    maxContextLength: 1_050_000,
    maxOutputTokens: 128_000,
    displayName: "GPT-5.4 Pro (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
  },
  "gpt-5.5": {
    key: "gpt-5.5",
    baseModel: "gpt-5.5",
    displayName: "GPT-5.5 (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
    maxContextLength: 1_050_000,
    maxOutputTokens: 128_000,
  },
  "gpt-5.5-pro": {
    key: "gpt-5.5-pro",
    baseModel: "gpt-5.5-pro",
    displayName: "GPT-5.5 Pro (Azure)",
    supportsTools: true,
    supportedApis: ["responses"],
  },
  "grok-4-1-fast-reasoning": {
    key: "grok-4-1-fast-reasoning",
    baseModel: "grok-4-1-fast-reasoning",
    maxContextLength: 128_000,
    maxOutputTokens: 128_000,
    displayName: "Grok 4.1 Fast Reasoning (Azure)",
    supportedApis: ["chat_completions"],
  }
};

function createAdaptiveClaudeTemplate(key: string, displayName: string): AzureModelTemplate {
  return {
    key,
    baseModel: key,
    displayName,
    supportsTools: true,
    supportedApis: ["messages"],
    maxContextLength: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: {
      supportsInstructions: true,
      supportsReasoning: true,
      supportedReasoningEfforts: getAnthropicReasoningEfforts(key),
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
    },
  };
}

export function getAzureModelInfo(configService: ConfigService): AzureAIModelInfo[] {
  const seenKeys = new Set<string>();

  return enabledAzureDeployments(configService)
    .map(([rawModelKey, rawDeploymentConfig]) => {
      const modelKey = normalizeAzureModelKey(rawModelKey);

      if (seenKeys.has(modelKey)) {
        throw new Error(
          `Duplicate Azure deployment key "${modelKey}". Do not define both "${modelKey}" and "azure/${modelKey}".`,
        );
      }

      seenKeys.add(modelKey);

      const deploymentConfig = normalizeAzureDeploymentConfig(rawDeploymentConfig, modelKey);
      const templateKey = normalizeAzureModelKey(deploymentConfig.template ?? modelKey);
      const template = azureModelTemplates[templateKey];

      let defaultSettings: AzureModelDefaultSettings | undefined;
      let displayName: string | undefined;
      let supportsTools: boolean | undefined;
      let supportedApis: AzureSupportedApi[] | undefined;
      let api: AzureSupportedApi | undefined;
      let maxContextLength: number | undefined;
      let maxOutputTokens: number | undefined;

      if (template) {
        // Use template defaults and merge with deployment config
        defaultSettings = mergeDefaultSettings(template.defaultSettings, deploymentConfig);
        displayName = deploymentConfig.displayName ?? template.displayName;
        supportsTools = deploymentConfig.supportsTools ?? template.supportsTools;
        supportedApis = deploymentConfig.supportedApis ?? template.supportedApis;
        api = deploymentConfig.api;
        maxContextLength = resolveDeploymentLimit(template, deploymentConfig, "maxContextLength");
        maxOutputTokens = resolveDeploymentLimit(template, deploymentConfig, "maxOutputTokens");
      } else {
        // No template: use deployment config only
        defaultSettings = deploymentConfig.defaultSettings;
        displayName = deploymentConfig.displayName ?? modelKey;
        supportsTools = deploymentConfig.supportsTools;
        supportedApis = deploymentConfig.supportedApis;
        api = deploymentConfig.api;
        maxContextLength = deploymentConfig.maxContextLength;
        maxOutputTokens = deploymentConfig.maxOutputTokens;
      }

      if (!template && maxContextLength === undefined) {
        throw new Error(
          `Azure deployment "${modelKey}" has no built-in template; configure maxContextLength explicitly.`,
        );
      }

      const model: AzureAIModelInfo = {
        ...template?.capabilities,
        ...(template ? { baseModel: template.baseModel } : {}),
        id: `azure/${modelKey}`,
        providerModel: deploymentConfig.deploymentName?.trim() || modelKey,
        displayName,
        provider: AZURE_PROVIDER,
        type: AZURE_MODEL_TYPE,
      };

      if (supportsTools !== undefined) {
        model.supportsTools = supportsTools;
      }

      if (supportedApis) {
        model.supportedApis = supportedApis;
      }
      if (api) {
        model.api = api;
      }

      if (maxContextLength !== undefined) {
        model.maxContextLength = maxContextLength;
      }

      if (template?.maxInputTokens !== undefined) {
        model.maxInputTokens = template.maxInputTokens;
      }

      if (maxOutputTokens !== undefined) {
        model.maxOutputTokens = maxOutputTokens;
      }

      if (defaultSettings) {
        model.defaultSettings = defaultSettings;
      }

      return model;
    });
}

function resolveDeploymentLimit(
  template: AzureModelTemplate,
  deployment: AzureDeploymentConfig,
  field: "maxContextLength" | "maxOutputTokens",
): number | undefined {
  const configured = deployment[field];
  const limit = template[field];

  if (template.maxInputTokens === undefined || configured === undefined || limit === undefined) {
    return configured ?? limit;
  }

  return Math.min(configured, limit);
}

/** Resolves the catalog model behind an Azure deployment without exposing it publicly. */
export function resolveAzureModelBaseModel(
  configService: ConfigService,
  modelId: string,
): string {
  const modelKey = normalizeAzureModelKey(modelId);
  const deploymentConfig = findAzureDeployment(configService, modelKey);
  const templateKey = normalizeAzureModelKey(deploymentConfig?.template ?? modelKey);

  return azureModelTemplates[templateKey]?.baseModel ?? templateKey;
}

interface AzureConnection {
  endpoint: string;
  apiKey: string;
}

export function resolveAzureConnection(config: ConfigService, modelId: string): AzureConnection {
  const connections = config.getOptional<Record<string, AzureConnection>>("ai.llm.providers.azure.connections");
  const key = normalizeAzureModelKey(modelId);

  if (!connections) {
    return {
      endpoint: config.getString("ai.llm.providers.azure.project.endpoint"),
      apiKey: config.getString("ai.llm.providers.azure.project.apiKey"),
    };
  }

  const deployment = findAzureDeployment(config, key);
  const names = Object.keys(connections);
  const name = deployment?.connection ?? (names.length === 1 ? names[0] : undefined);

  if (!deployment || !name || !Object.hasOwn(connections, name)) {
    throw new Error(`No Azure connection selected for deployment "${key}"`);
  }

  return connections[name];
}

export function azureOpenAIBaseUrl(endpoint: string): string {
  const base = endpoint?.trim();
  if (!base) {
    throw new Error("Missing Azure Foundry endpoint");
  }

  return `${trimTrailingSlashes(base)}/openai/v1/`;
}

function findAzureDeployment(config: ConfigService, modelKey: string): AzureDeploymentConfig | null | undefined {
  return enabledAzureDeployments(config).find(([id]) => normalizeAzureModelKey(id) === modelKey)?.[1];
}

function enabledAzureDeployments(config: ConfigService) {
  return Object.entries(getAzureDeployments(config)).filter(([, deployment]) => deployment?.enabled !== false);
}

function getAzureDeployments(configService: ConfigService): AzureDeploymentMap {
  const deployments =
    configService.getOptional<AzureDeploymentMap>("ai.llm.providers.azure.deployments") ?? {};

  if (typeof deployments !== "object" || deployments === null || Array.isArray(deployments)) {
    throw new Error(
      'Invalid config: "ai.llm.providers.azure.deployments" must be an object map.',
    );
  }

  return deployments;
}

function normalizeAzureDeploymentConfig(
  config: AzureDeploymentConfig | null | undefined,
  modelKey: string,
): AzureDeploymentConfig {
  if (config == null) {
    return {};
  }

  if (typeof config !== "object" || Array.isArray(config)) {
    throw new Error(
      `Invalid Azure deployment config for "${modelKey}". Each deployment must be an object, e.g. "gpt-5.4: {}".`,
    );
  }

  return config;
}

function normalizeAzureModelKey(value: string): string {
  const trimmed = value.trim();
  const withoutPrefix = trimmed.startsWith("azure/")
    ? trimmed.slice("azure/".length)
    : trimmed;

  if (!withoutPrefix) {
    throw new Error("Azure model key cannot be empty.");
  }

  return withoutPrefix;
}

function mergeDefaultSettings(
  templateDefaults: AzureModelDefaultSettings | undefined,
  deployment: AzureDeploymentConfig,
): AzureModelDefaultSettings | undefined {
  const merged = {
    ...(templateDefaults ?? {}),
    ...(deployment.defaultSettings ?? {}),
  };

  // A deployment with a known ceiling no longer needs the unversioned template's conservative default.
  if (deployment.maxOutputTokens !== undefined && deployment.defaultSettings?.maxTokens === undefined) {
    delete merged.maxTokens;
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
}
