import { strict as assert } from "node:assert";
import { ChatCompletionService } from "../../src/core/infrastructure/services/chat/ChatCompletionService.js";
import { ChatCompletionStreamService } from "../../src/core/infrastructure/services/chat/ChatCompletionStreamService.js";
import { OpenAIChatMessageMapper } from "../../src/core/infrastructure/mappers/chat/openai/OpenAIChatMessageMapper.js";
import { DefaultChatMessageTransformer } from "../../src/core/infrastructure/transformers/default/DefaultChatMessageTransformer.js";
import { LocalLLMChatProviderService } from "../../src/core/infrastructure/ai/llm/providers/local/LocalLLMChatProviderService.js";
import { OllamaService } from "../../src/core/infrastructure/ai/llm/providers/ollama/OllamaService.js";
import { OllamaLLMProvider, OllamaCloudLLMProvider } from "../../src/core/infrastructure/ai/llm/providers/ollama/OllamaLLMProvider.js";
import { OllamaCloudService } from "../../src/core/infrastructure/ai/llm/providers/ollama/OllamaCloudService.js";
import { OpenCodeCatalog } from "../../src/core/infrastructure/ai/llm/providers/opencode/OpenCodeCatalog.js";
import { OpenCodeLLMProvider } from "../../src/core/infrastructure/ai/llm/providers/opencode/OpenCodeLLMProvider.js";
import { OpenCodeService } from "../../src/core/infrastructure/ai/llm/providers/opencode/OpenCodeService.js";
import { LMStudioService } from "../../src/core/infrastructure/ai/llm/providers/lmstudio/LMStudioService.js";
import { LMStudioLLMProvider } from "../../src/core/infrastructure/ai/llm/providers/lmstudio/LMStudioLLMProvider.js";
import { ToolProcessor } from "../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js";
import type { LLMProvider } from "../../src/core/domain/ports/ai/llm/LLMProvider.js";
import type { LLMInputContentItem, Message } from "../../src/core/domain/models/messages/Message.js";
import type {
  RecordProviderToolInvocationInput,
  ToolInvocationService,
  UpdateProviderToolInvocationInput,
} from "../../src/core/domain/services/tools/ToolInvocationService.js";

const OLLAMA_MODEL = process.env.OLLAMA_LIVE_TEST_MODEL ?? "ollama/gemma4:12b";
const LMSTUDIO_MODEL = process.env.LMSTUDIO_LIVE_TEST_MODEL
  ?? "lmstudio/google/gemma-4-12b";
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const GREEN_SQUARE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NQQkAAAgAsesfymym8CEM9l9NtwQCgUAgEAgEAsGXYAGaIPgf4XTO5QAAAABJRU5ErkJggg==";

const logger = {
  info: (message: string) => console.log(`[local-llm] ${message}`),
  warn: (message: string) => console.warn(`[local-llm] ${message}`),
  error: (message: string) => console.error(`[local-llm] ${message}`),
  debug: (_message: string) => undefined,
};

const values: Record<string, unknown> = {
  "ai.llm.options.maxToolCallIterations": 5,
  "ai.llm.providers.opencode.enabled": process.argv.includes("--opencode"),
  "ai.llm.providers.opencode.apiKey": process.env.OPENCODE_API_KEY,
  "ai.llm.providers.opencode.requestTimeoutMs": 60_000,
  "ai.llm.providers.opencode.maximumRetries": 0,
  "ai.llm.providers.ollama.enabled": true,
  "ai.llm.providers.ollama.baseUrl":
    process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
  "ai.llm.providers.ollama.authToken": process.env.OLLAMA_AUTH_TOKEN ?? "",
  "ai.llm.providers.ollama.defaultContextLength": 4096,
  "ai.llm.providers.ollama.requestTimeoutMs": 120_000,
  "ai.llm.providers.ollama.maximumRetries": 1,
  "ai.llm.providers.ollama-cloud.enabled": process.argv.includes("--ollama-cloud"),
  "ai.llm.providers.ollama-cloud.apiKey": process.env.OLLAMA_API_KEY,
  "ai.llm.providers.ollama-cloud.requestTimeoutMs": 60_000,
  "ai.llm.providers.ollama-cloud.maximumRetries": 0,
  "ai.llm.providers.ollama-cloud.defaultContextLength": 32_768,
  "ai.llm.providers.lmstudio.enabled": true,
  "ai.llm.providers.lmstudio.baseUrl":
    process.env.LMSTUDIO_BASE_URL ?? "http://localhost:1234",
  "ai.llm.providers.lmstudio.apiToken": process.env.LMSTUDIO_API_TOKEN ?? "",
  "ai.llm.providers.lmstudio.defaultContextLength": 8192,
  "ai.llm.providers.lmstudio.requestTimeoutMs": 120_000,
  "ai.llm.providers.lmstudio.maximumRetries": 1,
};
const config = {
  getOptionalBoolean: (key: string) => typeof values[key] === "boolean" ? values[key] : undefined,
  getBoolean: (key: string) => Boolean(values[key]),
  getString: (key: string) => String(values[key]),
  getOptionalString: (key: string) => {
    const value = values[key];
    return typeof value === "string" ? value : undefined;
  },
  getNumber: (key: string) => Number(values[key]),
};
const schemas = [{
  name: "get_test_fact",
  description: "Return the deterministic local-provider test fact.",
  parameters: {},
}];
const toolProcessor = new ToolProcessor({
  getAllSchemas: () => schemas,
  getSchemasForReferences: (names: string[]) => {
    const requested = new Set(names);
    return schemas.filter((schema) => requested.has(schema.name));
  },
} as any);
let factLookups = 0;
const toolExecutor = {
  execute: async ({ toolName, context }: any) => {
    assert.equal(toolName, "get_test_fact");
    assert.equal(context.userId, "local-live-user");
    factLookups++;
    return { fact: 42 };
  },
};
const toolInvocationService = {
  recordProviderToolInvocation: createToolInvocation,
  updateProviderToolInvocation: createToolInvocation,
  pruneProviderRefsForTerminalRuns: async (_cutoff: Date, _limit: number) => 0,
} satisfies ToolInvocationService;

async function createToolInvocation(
  input: RecordProviderToolInvocationInput | UpdateProviderToolInvocationInput,
) {
  return {
    type: "tool_invocation" as const,
    toolInvocationId: `local-live-${input.providerToolCallId}`,
    contentItemId: `local-live-content-${input.providerToolCallId}`,
    toolId: input.functionName,
    functionName: input.functionName,
    status: input.status ?? "started",
  };
}

async function main(): Promise<void> {
  const chatCompletionService = new ChatCompletionService(
    logger,
    toolExecutor as any,
    toolProcessor,
  );
  const streamService = new ChatCompletionStreamService(
    toolExecutor as any,
    logger,
    toolProcessor,
    chatCompletionService,
  );
  const providerService = new LocalLLMChatProviderService(
    chatCompletionService,
    streamService,
    toolInvocationService,
    new DefaultChatMessageTransformer(),
    new OpenAIChatMessageMapper(),
    config as any,
  );
  if (process.argv.includes("--opencode")) {
    assert(process.env.OPENCODE_API_KEY, "Set OPENCODE_API_KEY for the OpenCode acceptance check");
    const catalog = new OpenCodeCatalog(config as never);
    const service = new OpenCodeService(config as never, catalog, toolProcessor);
    const provider = new OpenCodeLLMProvider(catalog, service, providerService);
    const model = process.env.OPENCODE_LIVE_TEST_MODEL ?? "opencode/deepseek/deepseek-v4.1-flash";
    await exerciseCloud(provider, model);
    return;
  }
  if (process.argv.includes("--ollama-cloud")) {
    assert(process.env.OLLAMA_API_KEY, "Set OLLAMA_API_KEY for the cloud acceptance check");
    const service = new OllamaCloudService(logger, config as never, toolProcessor);
    const provider = new OllamaCloudLLMProvider(service, providerService, config as never);
    const model = process.env.OLLAMA_CLOUD_LIVE_TEST_MODEL ?? "ollama-cloud/deepseek-v4.1-flash";
    await exerciseCloud(provider, model);
    return;
  }
  const ollamaService = new OllamaService(
    logger,
    config as any,
    toolProcessor as any,
    {
      getImageBase64FromUrl: async (url: string) => {
        const response = await fetch(url);
        return Buffer.from(await response.arrayBuffer()).toString("base64");
      },
    } as any,
  );
  const lmStudioService = new LMStudioService(
    logger,
    config as any,
    toolProcessor as any,
  );
  const providers = [
    {
      provider: new OllamaLLMProvider(
        ollamaService,
        providerService,
        config as any,
      ),
      model: OLLAMA_MODEL,
    },
    {
      provider: new LMStudioLLMProvider(
        lmStudioService,
        providerService,
        config as any,
      ),
      model: LMSTUDIO_MODEL,
    },
  ];

  for (const entry of providers) {
    await exerciseProvider(entry.provider, entry.model);
  }
}

async function exerciseCloud(provider: LLMProvider, model: string): Promise<void> {
  assert(provider.getResponseStream, `${provider.id} must support streaming for the cloud-provider acceptance suite`);
  const catalog = await provider.getModels();
  const selected = catalog.find(entry => entry.id === model);
  assert(selected?.supportsTools, "Select a cloud model with tool support");
  const prompt = "Call get_test_fact exactly once. Reply with the fact it returns.";
  const options = baseOptions(model, userMessage(prompt), {
    tools: [{ name: "get_test_fact" }],
    settings: { maxTokens: 1024 },
    requireCompleteOutput: true,
  });
  const response = textContent(await provider.getResponse(options));
  assert.match(response, /\b42\b/);
  assert.equal(factLookups, 1, "The completed request must execute the tool once");
  let streamed = "";
  for await (const event of provider.getResponseStream(options)) {
    if (event.type === "message.delta" && "delta" in event) streamed += event.delta;
  }
  assert.match(streamed, /\b42\b/);
  assert.equal(factLookups, 2, "The streamed request must execute the tool once");
  console.log(`[${provider.id}] passed completed and streamed tool rounds for ${model}`);
  if (selected.inputModalities?.includes("image")) {
    const vision = await provider.getResponse(baseOptions(model, [{ role: "user", content: [
      { type: "text", text: "Reply with the name of the color filling this image." },
      { type: "image", url: `data:image/png;base64,${GREEN_SQUARE_PNG}` },
    ] }], { settings: { maxTokens: 512 } }));
    assert.match(textContent(vision), /\bgreen\b/i);
    console.log(`[${provider.id}] passed image input for ${model}`);
  }
}

async function exerciseProvider(
  provider: LLMProvider,
  model: string,
): Promise<void> {
  console.log(`[local-llm] testing provider=${provider.id} model=${model}`);
  const before = await provider.getModels();
  const modelInfo = before.find((candidate) => candidate.id === model);
  assert(modelInfo, `${model} is not installed`);
  assert((modelInfo.maxContextLength ?? 0) > 0);
  assert.equal(
    modelInfo.supportsTools,
    true,
    `${model} must support tools for the local-provider acceptance suite`,
  );
  assert.equal(
    modelInfo.supportsReasoning,
    true,
    `${model} must support reasoning for the local-provider acceptance suite`,
  );
  assert(
    modelInfo.inputModalities?.includes("image"),
    `${model} must support image input for the local-provider acceptance suite`,
  );

  const text = await request(provider, model, "Reply with exactly LOCAL_OK.");
  assert(textContent(text).includes("LOCAL_OK"));

  const streamed = await collectStream(provider, model);
  assert(streamed.includes("STREAM_OK"));

  const tool = await request(
    provider,
    model,
    "Call get_test_fact, then answer with the returned number.",
    { tools: [{ name: "get_test_fact" }] },
  );
  assert(textContent(tool).includes("42"));

  const vision = await provider.getResponse(baseOptions(model, [{
    role: "user",
    content: [
      { type: "text", text: "Briefly identify that this is a tiny image." },
      { type: "image", url: `data:image/png;base64,${ONE_PIXEL_PNG}` },
    ],
  }], {
    tools: [],
    settings: { maxTokens: 256, reasoningEffort: "none" },
  }));
  assert(textContent(vision).length > 0);

  for (const reasoningEffort of ["none", "low"] as const) {
    const reasoning = await request(
      provider,
      model,
      "Reply with REASONING_OK.",
      { tools: [], settings: { reasoningEffort, maxTokens: 256 } },
    );
    assert(textContent(reasoning).includes("REASONING_OK"));
  }

  const json = await request(
    provider,
    model,
    "Return a JSON object with local set to true.",
    { tools: [], outputFormat: "json_object", requireCompleteOutput: true },
  );
  assert.equal(JSON.parse(textContent(json)).local, true);

  const settings = await request(
    provider,
    model,
    "Reply with SETTINGS_OK.",
    {
      tools: [],
      settings: {
        temperature: 0,
        maxTokens: 256,
        topP: 0.9,
        frequencyPenalty: 0,
        presencePenalty: 0,
      },
    },
  );
  assert(textContent(settings).includes("SETTINGS_OK"));

  const controller = new AbortController();
  controller.abort("live cancellation probe");
  await assert.rejects(
    provider.getResponse(baseOptions(model, userMessage("Never answer."), {
      tools: [],
      abortSignal: controller.signal,
    })),
  );

  await assert.rejects(
    provider.getResponse(baseOptions(model, userMessage(
      "Write a long paragraph with many complete sentences.",
    ), {
      tools: [],
      settings: { maxTokens: 1 },
      requireCompleteOutput: true,
    })),
  );

  const after = await provider.getModels();
  assert.deepEqual(
    after.map((candidate) => candidate.id).sort((left, right) => left.localeCompare(right)),
    before.map((candidate) => candidate.id).sort((left, right) => left.localeCompare(right)),
    `${provider.id} model catalog changed during inference`,
  );
  console.log(
    `[local-llm] passed provider=${provider.id}`
    + ` context=${modelInfo.maxContextLength}`
    + ` tools=${modelInfo.supportsTools === true}`
    + ` vision=${modelInfo.inputModalities?.includes("image") === true}`,
  );
}

async function request(
  provider: LLMProvider,
  model: string,
  prompt: string,
  overrides: Record<string, unknown> = {},
) {
  return provider.getResponse(baseOptions(
    model,
    userMessage(prompt),
    overrides,
  ));
}

async function collectStream(
  provider: LLMProvider,
  model: string,
): Promise<string> {
  assert(provider.getResponseStream);
  let value = "";
  for await (const event of provider.getResponseStream(baseOptions(
    model,
    userMessage("Reply with exactly STREAM_OK."),
    { tools: [], requireCompleteOutput: true },
  ))) {
    if (event.type === "message.delta" && "delta" in event) {
      value += event.delta;
    }
  }
  return value;
}

function baseOptions(
  model: string,
  messages: Message<LLMInputContentItem>[],
  overrides: Record<string, unknown> = {},
) {
  return {
    messages,
    model,
    userId: "local-live-user",
    toolExecutionContext: Object.freeze({ userId: "local-live-user" }),
    tools: [],
    settings: { maxTokens: 256, temperature: 0 },
    ...overrides,
  } as any;
}

function userMessage(text: string): Message<LLMInputContentItem>[] {
  return [{ role: "user", content: [{ type: "text", text }] }];
}

function textContent(result: unknown): string {
  if (!result || typeof result !== "object" || !("content" in result)) return "";
  const content = (result as Message).content;
  return content
    .filter((item) => item.type === "text")
    .map((item) => item.type === "text" ? item.text : "")
    .join("");
}

try {
  await main();
} catch (error) {
  console.error(
    `[local-llm] failed category=${error instanceof Error ? error.name : "unknown"}`,
  );
  process.exitCode = 1;
}
