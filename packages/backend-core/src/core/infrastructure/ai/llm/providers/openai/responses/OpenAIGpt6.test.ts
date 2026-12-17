import { expect } from "chai";
import sinon from "sinon";
import OpenAI from "openai";
import { ConfigService } from "@gaia-framework/config";
import { WinstonLoggerService } from "../../../../../services/logging/WinstonLoggerService.js";
import { DefaultToolExecutor } from "../../../../tools/executors/DefaultToolExecutor.js";
import { ToolProcessor } from "../../../../tools/processing/ToolProcessor.js";
import { getAzureModelInfo } from "../../azure/AzureConfig.js";
import { OpenAIResponsesApiService } from "./OpenAIResponsesApiService.js";

describe("OpenAI GPT-6 Responses routing", () => {
  const cases = [
    { model: "gpt-6.3-astra", effort: "low", sampling: false },
    { model: "gpt-6.2-astra", effort: "medium", sampling: false },
    { model: "gpt-6.2-sol", effort: "low", sampling: false },
    { model: "gpt-6.1-sol", effort: "low", sampling: false },
    { model: "gpt-6-luna", effort: "none", sampling: true },
    { model: "gpt-6.1-terra", effort: "none", sampling: true },
    { model: "gpt-6.1-terra", effort: "medium", sampling: false },
  ] as const;

  for (const { model, effort, sampling } of cases) {
    const providers = model === "gpt-6.1-terra"
      ? ["openai"] as const
      : ["openai", "azure"] as const;

    for (const provider of providers) {
      it(`serializes ${provider} ${model} for buffered and streaming requests`, async () => {
        const sandbox = sinon.createSandbox();
        const requests: Record<string, unknown>[] = [];
        const config = sandbox.createStubInstance(ConfigService);
        const processor = sandbox.createStubInstance(ToolProcessor);

        config.getNumber.returns(3);
        config.getOptional.withArgs("ai.llm.providers.azure.deployments").returns({
          "team-model": { template: model, deploymentName: "configured-deployment" },
        });
        processor.toTools.returns([]);

        const client = new OpenAI({
          apiKey: "fixture-key",
          maxRetries: 0,
          fetch: async (_url, init) => {
            const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
            requests.push(request);

            const response = { status: "completed", output: [], output_text: "done" };
            return request.stream
              ? new Response(`data: ${JSON.stringify({ type: "response.completed", response })}\n\n`, {
                headers: { "content-type": "text/event-stream" },
              })
              : Response.json(response);
          },
        });
        const service = new OpenAIResponsesApiService(
          sandbox.createStubInstance(WinstonLoggerService),
          client,
          sandbox.createStubInstance(DefaultToolExecutor),
          processor,
          config,
          { defaultSystemMessage: "fixture", memoryMessagePrefix: "fixture", conversationRecapInstructions: "fixture" },
        );
        const catalog = provider === "azure" ? getAzureModelInfo(config) : undefined;
        const params = {
          userId: "fixture-user",
          model: provider === "azure" ? "azure/team-model" : `openai/${model}`,
          messages: [{ role: "user" as const, content: "Hello" }],
          settings: { reasoningEffort: effort, temperature: 0, topP: 0.8 },
        };

        try {
          const result = await service.getResponse(params, undefined, catalog);
          const stream = await service.getResponseStream(params, undefined, catalog);
          for await (const _event of stream) { /* consume fixture */ }

          expect(result.kind).to.equal("completed");
          expect(requests).to.have.lengthOf(2);
          for (const request of requests) {
            expect(request).to.include({
              model: provider === "azure" ? "configured-deployment" : model,
              store: false,
            });
            expect(request.reasoning).to.deep.equal({ summary: "detailed", effort });
            if (sampling) {
              expect(request).to.include({ temperature: 0, top_p: 0.8 });
            } else {
              expect(request).not.to.have.property("temperature");
              expect(request).not.to.have.property("top_p");
            }
          }
          expect(requests[1].stream).to.equal(true);

          const inputLimit = provider === "azure" && model === "gpt-6.3-astra" ? 922_000 : 1_050_000 - 4096;
          for (const toolExecutionContext of [undefined, { userId: params.userId, subagentBudget: true }] as const) {
            const adapter = service.createContextAdapter({
              ...params,
              toolExecutionContext,
              settings: { ...params.settings, maxTokens: 4096 },
            }, undefined, catalog);

            expect(adapter.reservedOutputTokens).to.equal(4096);
            expect(adapter.contextWindowTokens).to.equal(inputLimit + adapter.reservedOutputTokens);
          }
        } finally {
          sandbox.restore();
        }
      });
    }
  }
});
