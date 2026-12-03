import { expect } from "chai";
import { TiktokenCodeReviewTokenCounter } from "./TiktokenCodeReviewTokenCounter.js";

describe("TiktokenCodeReviewTokenCounter", () => {
  it("uses the OpenAI tokenizer family for OpenAI and Azure GPT models", () => {
    const counter = new TiktokenCodeReviewTokenCounter();
    const text = "Review this bounded source evidence.";

    expect(counter.count(text, "openai/gpt-5.6-terra"))
      .to.equal(counter.count(text, "azure/gpt-5.6-sol"));
  });

  it("uses a conservative byte ceiling for unknown provider tokenizers", () => {
    const counter = new TiktokenCodeReviewTokenCounter();
    const text = "Evidence with Unicode: \u4f60\u597d";

    expect(counter.count(text, "custom/unknown-model"))
      .to.be.at.least(Buffer.byteLength(text, "utf8"));
  });
});
