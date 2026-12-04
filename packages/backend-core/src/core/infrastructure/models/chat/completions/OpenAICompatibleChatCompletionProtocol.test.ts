import { expect } from "chai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions.js";
import { createOpenAICompatibleMessageCodec } from "./OpenAICompatibleChatCompletionProtocol.js";
import { validateChatCompletionResponse } from "./ChatCompletionResponseValidator.js";

describe("OpenAI-compatible Chat Completions protocol", () => {
  it("keeps the current tool turn's reasoning only for providers that require it", () => {
    const raw = { choices: [{ index: 0, finish_reason: "tool_calls", message: {
      role: "assistant", content: null, reasoning: "Use the lookup tool.",
      tool_calls: [{ id: "call", type: "function", function: { name: "lookup", arguments: "{}" } }],
    } }] };
    const message = validateChatCompletionResponse(raw, undefined, { preserveToolCallReasoning: true }).choices[0].message;
    const codec = createOpenAICompatibleMessageCodec({ preserveToolCallReasoning: true });
    expect(codec.createAssistantToolCallMessage(message)).to.have.property("reasoning", "Use the lookup tool.");
    expect(validateChatCompletionResponse(raw).choices[0].message).not.to.have.property("reasoning");
    expect(createOpenAICompatibleMessageCodec().createAssistantToolCallMessage(message)).not.to.have.property("reasoning");
  });

  it("emits the strict tool-result wire shape", () => {
    const codec = createOpenAICompatibleMessageCodec<ChatCompletionMessageParam>();

    expect(codec.createToolResultMessage({
      toolCallId: "call-1",
      toolName: "lookup",
      content: "result",
    })).to.deep.equal({
      role: "tool",
      content: "result",
      tool_call_id: "call-1",
    });
  });
});
