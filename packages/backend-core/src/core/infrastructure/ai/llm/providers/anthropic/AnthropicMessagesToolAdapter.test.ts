import { expect } from "chai";
import sinon from "sinon";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import { buildAnthropicMessagesTools } from "./AnthropicMessagesToolAdapter.js";

describe("AnthropicMessagesToolAdapter", () => {
  afterEach(() => sinon.restore());

  it("resolves selected GAIA references into complete Anthropic tools", () => {
    const toolProcessor = sinon.createStubInstance(ToolProcessor);
    const references = [{ name: "lookup_context" }];
    toolProcessor.getSchemasForTools.withArgs(references).returns([{
      name: "lookup_context",
      description: "Look up bounded context",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          filters: {
            type: "object",
            properties: {
              active: { type: "boolean" },
            },
          },
        },
        required: ["query"],
      },
    }]);

    const result = buildAnthropicMessagesTools(toolProcessor, references);

    expect(result).to.deep.equal([{
      name: "lookup_context",
      description: "Look up bounded context",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string" },
          filters: {
            type: "object",
            properties: {
              active: { type: "boolean" },
            },
          },
        },
        required: ["query"],
      },
    }]);
  });

  it("emits a valid object schema for parameterless tools", () => {
    const toolProcessor = sinon.createStubInstance(ToolProcessor);
    toolProcessor.getSchemasForTools.returns([{
      name: "get_status",
      description: "Get status",
      parameters: {},
    }]);

    expect(buildAnthropicMessagesTools(toolProcessor)).to.deep.equal([{
      name: "get_status",
      description: "Get status",
      input_schema: { type: "object", properties: {} },
    }]);
  });
});
