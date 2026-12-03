import { expect } from "chai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions.js";
import { createOpenAICompatibleMessageCodec } from "./OpenAICompatibleChatCompletionProtocol.js";

describe("OpenAI-compatible Chat Completions protocol", () => {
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
