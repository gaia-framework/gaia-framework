import "reflect-metadata";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { describe, it } from "mocha";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { ToolProcessor } from "../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js";
import { GoogleAIService } from "../../../src/core/infrastructure/ai/llm/providers/google/GoogleAIService.js";
import {
  providerCredential,
  providerRequestSignal,
} from "./support/ProviderAcceptanceConfiguration.ts";
import { createAcceptanceBudget } from "./support/ProviderRequestBudget.ts";

const providerSuite =
  process.env.GAIA_RUN_TEXT_PROVIDER_ACCEPTANCE === "true"
    ? describe
    : describe.skip;
const marker = "ORCHID724";

providerSuite("Bounded provider text protocol", function () {
  this.timeout(35000);
  const output =
    process.env.GAIA_TEXT_PROVIDER_OUTPUT_DIRECTORY ??
    fileURLToPath(
      new URL("../../../../../out/provider-text/", import.meta.url),
    );
  const reserve = createAcceptanceBudget(output, {
    requestLimit: 12,
    imageLimit: 0,
  });
  for (const provider of ["openai", "meta"] as const) {
    for (const streaming of [false, true]) {
      it(`${provider} ${streaming ? "streaming" : "completed"} response returns synthetic marker and usage`, async () => {
        const key = providerCredential(provider, process.env);
        const model =
          provider === "meta"
            ? process.env.GAIA_META_ACCEPTANCE_MODEL
            : process.env.GAIA_OPENAI_ACCEPTANCE_MODEL;
        assert(
          key && model,
          "Opt-in provider tests require explicit credential and model environment values",
        );
        await reserve(
          `${provider}/${model}`,
          0,
          streaming ? "text-stream" : "text-response",
        );
        const client = new OpenAI({
          apiKey: key,
          baseURL: provider === "meta" ? "https://api.meta.ai/v1" : undefined,
          maxRetries: 0,
          timeout: 30000,
          logLevel: "off",
        });
        const signal = providerRequestSignal();
        const request = {
          model,
          input: `Reply ${marker} only.`,
          store: false,
          max_output_tokens: 512,
        };
        if (!streaming) {
          const response = await client.responses.create(request, { signal });
          assert.equal(response.status, "completed");
          assert(
            response.output_text.includes(marker),
            "Provider must return the synthetic marker",
          );
          assert(
            response.usage && Number.isSafeInteger(response.usage.input_tokens),
          );
          return;
        }
        const stream = await client.responses.create(
          { ...request, stream: true },
          { signal },
        );
        let text = "";
        let completed = false;
        for await (const event of stream) {
          if (event.type === "response.output_text.delta") text += event.delta;
          if (event.type === "response.completed") {
            completed = true;
            assert(
              event.response.usage &&
                Number.isSafeInteger(event.response.usage.output_tokens),
            );
          }
          assert(
            event.type !== "error" && event.type !== "response.failed",
            "Provider stream must not fail",
          );
        }
        signal.throwIfAborted();
        assert(
          completed && text.includes(marker),
          "Provider stream must finish with the synthetic marker",
        );
      });
    }
  }
  for (const streaming of [false, true]) {
    it(`google ${streaming ? "streaming" : "completed"} content returns synthetic marker and usage`, async () => {
      const apiKey = providerCredential("google", process.env);
      const model = process.env.GAIA_GOOGLE_ACCEPTANCE_MODEL;
      assert(
        apiKey && model,
        "Opt-in Google tests require explicit credential and model environment values",
      );
      const sandbox = sinon.createSandbox();

      try {
        const config = sandbox.createStubInstance(ConfigService);
        config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns(apiKey);
        const tools = sandbox.createStubInstance(ToolProcessor);
        tools.getSchemasForTools.returns([]);
        const logger = { info() {}, warn() {}, error() {}, debug() {} };
        const service = new GoogleAIService(logger, tools, config);
        assert(
          service.getProfile(model)?.kind === "text",
          "Text acceptance requires a supported text model",
        );
        const client = new GoogleGenAI({
          apiKey,
          httpOptions: {
            timeout: 30000,
            retryOptions: { attempts: 1 },
            fetch: async (input, init) => {
              await reserve(
                `google/${model}`,
                0,
                streaming ? "text-stream" : "text-response",
              );
              return fetch(input, init);
            },
          },
        });
        Reflect.set(service, "client", client);
        const signal = providerRequestSignal();
        const contents = [
          { role: "user", parts: [{ text: `Reply ${marker} only.` }] },
        ];
        const options = {
          settings: { maxTokens: 1024, reasoningEffort: "low" as const },
          abortSignal: signal,
        };

        if (!streaming) {
          const response = await service.getModelResponse(
            contents,
            model,
            options,
          );
          assert(
            response.text?.includes(marker),
            "Google must return the synthetic marker",
          );
          assert(
            response.usageMetadata &&
              Number.isSafeInteger(response.usageMetadata.promptTokenCount),
          );
          return;
        }

        const stream = await service.getModelResponseStream(
          contents,
          model,
          options,
        );
        let text = "";
        let tokens: number | undefined;

        for await (const chunk of stream) {
          text += chunk.text ?? "";
          tokens = chunk.usageMetadata?.totalTokenCount ?? tokens;
        }

        signal.throwIfAborted();
        assert(
          text.includes(marker) &&
            tokens !== undefined &&
            Number.isSafeInteger(tokens),
        );
      } finally {
        sandbox.restore();
      }
    });
  }
});
