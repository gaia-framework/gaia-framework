import { expect } from "chai";
import {
  createCodeReviewEvalResponsesTarget,
  validateCodeReviewEvalModel,
} from "./CodeReviewEvalResponsesClient.js";

describe("CodeReviewEvalResponsesClient", () => {
  it("resolves an OpenAI model without exposing its credential", () => {
    const target = createCodeReviewEvalResponsesTarget("openai/gpt-5.6-terra", {
      OPENAI_API_KEY: "test-openai-key",
    });

    expect(target.providerModel).to.equal("gpt-5.6-terra");
    expect(target.supportsReasoning).to.equal(true);
  });

  it("resolves an Azure Responses model against the Foundry OpenAI endpoint", () => {
    const target = createCodeReviewEvalResponsesTarget("azure/gpt-5.6-sol", {
      AZURE_FOUNDRY_PROJECT_ENDPOINT: "https://example.services.ai.azure.com/api/projects/example/",
      AZURE_FOUNDRY_PROJECT_API_KEY: "test-azure-key",
      AZURE_DEPLOYMENT_GPT_5_6_SOL: "team-review",
    });

    expect(target.providerModel).to.equal("team-review");
    expect(target.supportsReasoning).to.equal(true);
  });

  it("rejects unsupported providers and missing Azure credentials", () => {
    expect(() => validateCodeReviewEvalModel("google/model")).to.throw(
      "--model must be an OpenAI or Azure GAIA model ID",
    );
    expect(() => createCodeReviewEvalResponsesTarget("azure/gpt-5.6-sol", {})).to.throw(
      "Azure Foundry project endpoint is required",
    );
  });
});
