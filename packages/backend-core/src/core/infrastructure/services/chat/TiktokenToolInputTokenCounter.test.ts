import { expect } from "chai";
import sinon from "sinon";
import { ToolProcessor } from "../../ai/tools/processing/ToolProcessor.js";
import { TiktokenToolInputTokenCounter } from "./TiktokenToolInputTokenCounter.js";

describe("TiktokenToolInputTokenCounter", () => {
  it("counts a normalized tool payload with literal tokenizer markers", () => {
    const toolProcessor = sinon.createStubInstance(ToolProcessor);
    toolProcessor.getSchemasForTools.returns([{
      name: "get_status",
      description: "Get the current status or <|endoftext|>",
      parameters: {
        type: "object",
        properties: {},
      },
    }]);
    const counter = new TiktokenToolInputTokenCounter(toolProcessor);
    const tools = [{ name: "get_status" }];

    const result = counter.countInputTokens(tools);

    expect(result).to.be.greaterThan(8);
    sinon.assert.calledWith(toolProcessor.getSchemasForTools, tools);
  });

  it("returns zero when no tool schemas are active", () => {
    const toolProcessor = sinon.createStubInstance(ToolProcessor);
    toolProcessor.getSchemasForTools.returns([]);
    const counter = new TiktokenToolInputTokenCounter(toolProcessor);

    expect(counter.countInputTokens()).to.equal(0);
  });
});
