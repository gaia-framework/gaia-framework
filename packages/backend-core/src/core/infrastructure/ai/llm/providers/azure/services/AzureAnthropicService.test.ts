import { expect } from "chai";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import type { ToolProcessor } from "../../../../tools/processing/ToolProcessor.js";
import { AzureAnthropicService, toAnthropicFoundryBaseURL } from "./AzureAnthropicService.js";

describe("AzureAnthropicService", () => {
  const deployments = {
    "team-opus": { template: "claude-opus-4-8", deploymentName: "company-opus-prod" },
    "team-small": { template: "claude-sonnet-5-5", maxOutputTokens: 2_048 },
    "team-limited": { template: "claude-sonnet-5-5", maxOutputTokens: 32_768 },
    "team-legacy": { template: "claude-opus-4-6", deploymentName: "company-legacy-prod" },
  };

  function createService() {
    const config = { getOptional: sinon.stub().returns(deployments), getString: sinon.stub().returns("configured") } as unknown as ConfigService;
    const tools = { getSchemasForTools: sinon.stub().returns([]) } as unknown as ToolProcessor;
    const logger: LoggerService = { debug() {}, info() {}, warn() {}, error() {} };
    const service = new AzureAnthropicService(logger, tools, config);
    const finalMessage = sinon.stub().resolves({ content: [], stop_reason: "end_turn" });
    const stream = sinon.stub().returns({ finalMessage, abort: sinon.stub() });

    sinon.stub(service as any, "getAnthropicClient").returns({ messages: { stream } });

    return { service, stream };
  }

  it("normalizes the Foundry project endpoint to one Anthropic suffix", () => {
    expect(toAnthropicFoundryBaseURL("https://project.services.ai.azure.com"))
      .to.equal("https://project.services.ai.azure.com/anthropic/");
    expect(toAnthropicFoundryBaseURL("https://project.services.ai.azure.com/anthropic/"))
      .to.equal("https://project.services.ai.azure.com/anthropic/");
    expect(toAnthropicFoundryBaseURL("https://project.services.ai.azure.com/anthropic/anthropic"))
      .to.equal("https://project.services.ai.azure.com/anthropic/");
  });

  it("streams the model or deployment maximum even for a buffered answer", async () => {
    const { service, stream } = createService();

    await service.createMessage([], "azure/team-opus");
    service.createMessageStream([], "azure/team-limited");

    expect(stream.firstCall.args[0].max_tokens).to.equal(128_000);
    expect(stream.secondCall.args[0].max_tokens).to.equal(32_768);
  });

  it("keeps the smaller deployment allowance for delegated calls without a requested ceiling", async () => {
    const { service, stream } = createService();

    await service.createMessage([], "azure/team-small", undefined, undefined, undefined, { userId: "user", subagentBudget: true });

    expect(stream.firstCall.args[0].max_tokens).to.equal(2_048);
  });

  it("targets the customer deployment while applying the template's effort policy", async () => {
    const { service, stream } = createService();

    await service.createMessage([], "azure/team-opus", undefined, 2048, undefined, undefined, "xhigh");

    expect(stream.firstCall.args[0]).to.include({ model: "company-opus-prod", max_tokens: 2048 });
    expect(stream.firstCall.args[0].output_config).to.deep.equal({ effort: "xhigh" });
    expect(stream.firstCall.args[0].thinking).to.deep.equal({ type: "adaptive", display: "summarized" });
  });

  it("carries effort through tool requests and keeps omission and unsupported levels off the wire", async () => {
    const { service, stream } = createService();
    const model = { id: "azure/team-legacy", providerModel: "company-legacy-prod", provider: "Azure", type: "llm" as const, displayName: "Legacy" };

    await service.createToolMessage([], model, [], undefined, 2048, undefined, undefined, "max");
    await service.createToolMessage([], model, [], undefined, 2048, undefined, undefined, "xhigh");
    await service.createToolMessage([], model, [], undefined, 2048);

    expect(stream.getCall(0).args[0].output_config).to.deep.equal({ effort: "max" });
    expect(stream.getCall(1).args[0].output_config).to.be.undefined;
    expect(stream.getCall(2).args[0].output_config).to.be.undefined;
  });

  it("summarizes on the configured deployment without an explicit thinking mode", async () => {
    const { service, stream } = createService();
    const model = { id: "azure/team-opus", providerModel: "company-opus-prod", provider: "Azure", type: "llm" as const, displayName: "Opus" };
    const controller = new AbortController();

    await service.summarizeContext([], model, "Summary instructions", 4096, controller.signal);

    expect(stream.firstCall.args[0]).to.deep.equal({
      model: "company-opus-prod", messages: [], system: "Summary instructions", max_tokens: 4096,
      output_config: { effort: "low" },
    });
    expect(stream.firstCall.args[1]).to.deep.equal({ signal: controller.signal, maxRetries: 0 });
  });
});
