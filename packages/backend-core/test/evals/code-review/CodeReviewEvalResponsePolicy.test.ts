import { expect } from "chai";
import { LLMResponseIncompleteError } from "../../../src/core/domain/errors/LLMResponseIncompleteError.js";
import {
  assertCompleteCodeReviewEvalResponse,
  buildCodeReviewEvalResponseRequest,
} from "./CodeReviewEvalResponsePolicy.js";

describe("CodeReviewEvalResponsePolicy", () => {
  it("preserves structured-output and completion settings for live eval adapters", () => {
    const request = buildCodeReviewEvalResponseRequest({
      userId: "service-user",
      model: "azure/gpt-5.6-sol",
      instructions: "Review",
      input: "Evidence",
      outputFormat: "json_object",
      requireCompleteOutput: true,
      settings: { reasoningEffort: "medium", maxTokens: 16_384 },
    }, { providerModel: "team-review", supportsReasoning: true });

    expect(request).to.deep.include({
      model: "team-review",
      max_output_tokens: 16_384,
      store: false,
    });
    expect(request.reasoning).to.deep.equal({ effort: "medium" });
    expect(request.text).to.deep.equal({ format: { type: "json_object" } });
  });

  it("omits reasoning settings for models that do not support reasoning", () => {
    const request = buildCodeReviewEvalResponseRequest({
      userId: "service-user",
      model: "openai/gpt-4.1",
      instructions: "Review",
      input: "Evidence",
      settings: { reasoningEffort: "medium", maxTokens: 4_000 },
    }, { providerModel: "team-review", supportsReasoning: false });

    expect(request).not.to.have.property("reasoning");
  });

  it("rejects incomplete output only when the invocation requires completion", () => {
    expect(() => assertCompleteCodeReviewEvalResponse(true, {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
    })).to.throw(LLMResponseIncompleteError);
    expect(() => assertCompleteCodeReviewEvalResponse(false, {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
    })).not.to.throw();
  });
});
