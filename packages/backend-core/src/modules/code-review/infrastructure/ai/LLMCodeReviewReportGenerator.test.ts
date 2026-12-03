import { expect } from "chai";
import type { Message } from "../../../../core/domain/models/messages/Message.js";
import type { AgentInvocationService } from "../../../../core/application/services/agents/AgentInvocationService.js";
import type { CodeReviewPromptBundle } from "../../application/ports/CodeReviewPromptBundle.js";
import { LLMCodeReviewReportGenerator } from "./LLMCodeReviewReportGenerator.js";

const PROMPTS: CodeReviewPromptBundle = Object.freeze({
  reviewInstructions: "BUNDLED REVIEW POLICY",
  verificationInstructions: "BUNDLED VERIFICATION POLICY",
  reportInstructions: "BUNDLED REPORT POLICY",
  contentHash: "a".repeat(64),
});

describe("LLMCodeReviewReportGenerator", () => {
  it("creates a bounded change-only report without raw source", async () => {
    let capturedInput = "";
    let capturedInstructions = "";
    let capturedOutputFormat: string | undefined;
    let capturedRequireCompleteOutput: boolean | undefined;
    const invocations: AgentInvocationService = {
      async invoke(request): Promise<Message> {
        capturedInput = request.input;
        capturedInstructions = request.instructions;
        capturedOutputFormat = request.outputFormat;
        capturedRequireCompleteOutput = request.requireCompleteOutput;
        return {
          role: "assistant",
          content: [{ type: "text", text: JSON.stringify({
            overview: "Updates code-review reporting and guidance.",
            changes: ["Adds summaries."],
          }) }],
        };
      },
    };
    const generator = new LLMCodeReviewReportGenerator(invocations, { count: text => text.length }, PROMPTS);
    const report = await generator.generate({
      serviceUserId: "service",
      model: "openai/test",
      sources: [{ overview: "Updates reporting.", changes: ["Adds summaries."] }],
      maximumAttempts: 1,
      maximumOutputTokens: 4_000,
    });
    expect(report.changes).to.deep.equal(["Adds summaries."]);
    expect(report.version).to.equal(1);
    expect(capturedInput).to.not.include("baseContent");
    expect(capturedInput).to.include("JSON object");
    expect(capturedInstructions).to.equal(PROMPTS.reportInstructions);
    expect(capturedOutputFormat).to.equal("json_object");
    expect(capturedRequireCompleteOutput).to.equal(true);
    expect(generator.estimateInputTokens(
      [{ overview: "Updates reporting.", changes: ["Adds summaries."] }],
      "openai/gpt-5.6-terra",
    ))
      .to.equal(PROMPTS.reportInstructions.length + capturedInput.length);
  });

  it("accepts a truthful two-change report", async () => {
    const invocations: AgentInvocationService = {
      async invoke(): Promise<Message> {
        return {
          role: "assistant",
          content: [{ type: "text", text: JSON.stringify({
            overview: "Updates two focused behaviors.",
            changes: ["Updates request validation.", "Adds regression coverage."],
          }) }],
        };
      },
    };
    const generator = new LLMCodeReviewReportGenerator(invocations, { count: text => text.length }, PROMPTS);

    const report = await generator.generate({
      serviceUserId: "service",
      model: "openai/test",
      sources: [{ overview: "Two changes.", changes: ["Validation.", "Tests."] }],
      maximumAttempts: 1,
      maximumOutputTokens: 4_000,
    });

    expect(report.changes).to.deep.equal(["Updates request validation.", "Adds regression coverage."]);
  });

  it("rejects report fields that become blank after normalization", async () => {
    const invocations: AgentInvocationService = {
      async invoke(): Promise<Message> {
        return {
          role: "assistant",
          content: [{ type: "text", text: JSON.stringify({ overview: "   ", changes: ["\t"] }) }],
        };
      },
    };
    const generator = new LLMCodeReviewReportGenerator(invocations, { count: text => text.length }, PROMPTS);
    try {
      await generator.generate({
        serviceUserId: "service",
        model: "openai/test",
        sources: [{ overview: "Updates reporting.", changes: ["Adds summaries."] }],
        maximumAttempts: 1,
        maximumOutputTokens: 4_000,
      });
      expect.fail("Expected blank normalized report fields to be rejected");
    } catch (error) {
      expect((error as Error).message).to.include("invalid structured output");
    }
  });
});
