import { expect } from "chai";
import type { LLMTool } from "../../../../../../domain/models/tools/LLMTool.js";
import { buildOpenAIResponsesTools } from "./OpenAIResponsesToolAdapter.js";

const customTool: LLMTool = {
  type: "function",
  function: {
    name: "lookup_context",
    description: "Look up trusted context.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
      },
      required: ["query"],
    },
  },
};

describe("OpenAIResponsesToolAdapter", () => {
  it("builds exact permissive function, web-search, and Code Interpreter tools", () => {
    const tools = buildOpenAIResponsesTools({
      customTools: [customTool],
      selectedBuiltInToolNames: ["web_search_preview", "code_interpreter"],
      providerModel: "gpt-5.4",
      deepResearch: false,
    });

    expect(tools).to.deep.equal([
      {
        type: "function",
        name: "lookup_context",
        description: "Look up trusted context.",
        parameters: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
        strict: false,
      },
      { type: "web_search_preview" },
      { type: "code_interpreter", container: { type: "auto" } },
    ]);
  });

  it("constructs computer use only for a compatible provider model", () => {
    expect(buildOpenAIResponsesTools({
      customTools: [],
      selectedBuiltInToolNames: ["computer_use_preview"],
      providerModel: "computer-use-preview",
      deepResearch: false,
    })).to.deep.equal([{
      type: "computer_use_preview",
      display_width: 1280,
      display_height: 800,
      environment: "linux",
    }]);

    expect(buildOpenAIResponsesTools({
      customTools: [],
      selectedBuiltInToolNames: ["computer_use_preview"],
      providerModel: "gpt-5.4",
      deepResearch: false,
    })).to.deep.equal([]);
  });

  it("limits deep research to supported built-ins and adds web search", () => {
    expect(buildOpenAIResponsesTools({
      customTools: [customTool],
      selectedBuiltInToolNames: ["code_interpreter"],
      providerModel: "o3-deep-research",
      deepResearch: true,
    })).to.deep.equal([
      { type: "code_interpreter", container: { type: "auto" } },
      { type: "web_search_preview" },
    ]);
  });

  it("rejects unknown built-in tool names instead of widening their discriminator", () => {
    expect(() => buildOpenAIResponsesTools({
      customTools: [],
      selectedBuiltInToolNames: ["apply_patch"],
      providerModel: "gpt-5.4",
      deepResearch: false,
    })).to.throw("Unsupported OpenAI Responses built-in tool: apply_patch");
  });
});
