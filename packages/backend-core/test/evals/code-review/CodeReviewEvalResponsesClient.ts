import { trimTrailingSlashes } from "../../../src/shared/utils/trimSlashes.js";
import OpenAI from "openai";
import { openaiModelInfo } from "../../../src/core/infrastructure/ai/llm/providers/openai/OpenAIConfig.js";

export interface CodeReviewEvalResponsesTarget {
  readonly client: OpenAI;
  readonly providerModel: string;
  readonly supportsReasoning: boolean;
}

export function createCodeReviewEvalResponsesTarget(
  model: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): CodeReviewEvalResponsesTarget {
  const match = /^(openai|azure)\/([A-Za-z0-9._-]+)$/.exec(model);
  if (!match) {
    throw new Error("--model must be an OpenAI or Azure GAIA model ID");
  }

  const [, provider, modelKey] = match;
  const supportsReasoning = openaiModelInfo
    .some(modelInfo => modelInfo.providerModel === modelKey && modelInfo.supportsReasoning);
  if (provider === "openai") {
    return Object.freeze({
      client: new OpenAI({
        apiKey: requireEnvironmentValue(environment, "OPENAI_API_KEY", "OpenAI API key"),
        timeout: 60_000,
        maxRetries: 2,
      }),
      providerModel: modelKey,
      supportsReasoning,
    });
  }

  const endpoint = requireEnvironmentValue(
    environment,
    "AZURE_FOUNDRY_PROJECT_ENDPOINT",
    "Azure Foundry project endpoint",
  );
  return Object.freeze({
    client: new OpenAI({
      apiKey: requireEnvironmentValue(
        environment,
        "AZURE_FOUNDRY_PROJECT_API_KEY",
        "Azure Foundry project API key",
      ),
      baseURL: `${trimTrailingSlashes(endpoint)}/openai/v1/`,
      timeout: 60_000,
      maxRetries: 2,
    }),
    providerModel: resolveAzureDeploymentName(modelKey!, environment),
    supportsReasoning,
  });
}

export function validateCodeReviewEvalModel(model: string): void {
  if (!/^(openai|azure)\/[A-Za-z0-9._-]+$/.test(model)) {
    throw new Error("--model must be an OpenAI or Azure GAIA model ID");
  }
}

function requireEnvironmentValue(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  label: string,
): string {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`${label} is required for the live code-review evaluation`);
  return value;
}

function resolveAzureDeploymentName(
  modelKey: string,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const environmentName = `AZURE_DEPLOYMENT_${modelKey
    .toLocaleUpperCase("en-US")
    .replaceAll(/[^A-Z0-9]/g, "_")}`;
  return environment[environmentName]?.trim() || modelKey;
}
