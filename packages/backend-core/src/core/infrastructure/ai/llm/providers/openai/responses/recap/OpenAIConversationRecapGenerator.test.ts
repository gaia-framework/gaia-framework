import { expect } from "chai";
import sinon from "sinon";
import OpenAI from "openai";
import { ConfigService } from "@gaia-framework/config";
import { WinstonLoggerService } from "../../../../../../services/logging/WinstonLoggerService.js";
import { TelemetryMetricsService } from "../../../../../../services/telemetry/TelemetryMetricsService.js";
import { OpenAIConversationRecapGenerator } from "./OpenAIConversationRecapGenerator.js";

describe("OpenAIConversationRecapGenerator", () => {
  let parse: sinon.SinonStub;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let logger: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let metrics: sinon.SinonStubbedInstance<TelemetryMetricsService>;

  beforeEach(() => {
    parse = sinon.stub();
    config = sinon.createStubInstance(ConfigService);
    logger = sinon.createStubInstance(WinstonLoggerService);
    metrics = sinon.createStubInstance(TelemetryMetricsService);
    config.getOptionalBoolean.withArgs("conversationRecall.recap.enabled").returns(false);
    config.getOptionalNumber.withArgs("conversationRecall.recap.requestTimeoutMs").returns(12_345);
  });

  function createGenerator() {
    return new OpenAIConversationRecapGenerator({ responses: { parse } } as unknown as OpenAI, config, logger, metrics);
  }

  const input = {
    modelId: "openai/gpt-5.6-terra",
    instructions: "Trusted policy",
    evidence: '{"conversations":[]}',
    maximumOutputTokens: 400,
  } as const;

  it("uses Responses Structured Outputs without tools or storage", async () => {
    parse.resolves({
      output_parsed: { claims: [], conflicts: [] },
      output: [],
      usage: { input_tokens: 10, output_tokens: 2 },
    });
    const result = await createGenerator().generate(input);
    const [request, options] = parse.firstCall.args;
    expect(request).to.include({ model: "gpt-5.6-terra", input: input.evidence, store: false, max_output_tokens: 400 });
    expect(request).to.not.have.property("tools");
    expect(request.reasoning).to.deep.equal({ effort: "medium" });
    expect(request.text.format).to.include({ type: "json_schema", name: "conversation_recap" });
    expect(options).to.deep.include({ timeout: 12_345, maxRetries: 2 });
    expect(result).to.include({ inputTokens: 10, outputTokens: 2 });
  });

  it("classifies malformed structured output for the application retry policy", async () => {
    const schemaError = new Error("structured output schema parse failed");
    schemaError.name = "ZodError";
    parse.rejects(schemaError);
    await expect(createGenerator().generate(input)).to.be.rejectedWith("Conversation recap output was invalid");
    sinon.assert.calledOnce(parse);
    sinon.assert.notCalled(logger.warn);
  });

  it("fails closed on refusals and unsupported models", async () => {
    parse.resolves({ output_parsed: null, output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] });
    await expect(createGenerator().generate(input)).to.be.rejectedWith("generation failed");
    await expect(createGenerator().generate({ ...input, modelId: "openai/gpt-5.5" })).to.be.rejectedWith("generation failed");
  });

  it("classifies SDK cancellation without exposing provider details", async () => {
    parse.rejects(new OpenAI.APIUserAbortError({ message: "private cancellation detail" }));

    await expect(createGenerator().generate(input)).to.be.rejectedWith("generation failed");

    sinon.assert.calledWith(logger.warn, "Conversation recap provider call failed", { reason: "cancelled" });
  });

  it("rejects enabled startup configuration that is not Responses Structured Outputs", () => {
    config.getOptionalBoolean.withArgs("conversationRecall.recap.enabled").returns(true);
    config.getOptionalString.withArgs("conversationRecall.recap.model").returns("openai/gpt-5.5");
    expect(() => createGenerator()).to.throw("Structured Outputs");
  });
});
