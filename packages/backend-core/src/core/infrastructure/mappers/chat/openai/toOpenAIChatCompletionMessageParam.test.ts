import { expect } from "chai";
import {
  ChatCompletionMessage,
  ChatCompletionRoles,
  ChatCompletionToolResultMessage,
} from "../../../models/chat/messages/ChatCompletionMessage.js";
import { toOpenAIChatCompletionMessageParam } from "./toOpenAIChatCompletionMessageParam.js";

describe("toOpenAIChatCompletionMessageParam", () => {
  it("converts legacy assistant tool-call messages to SDK parameters", () => {
    const result = toOpenAIChatCompletionMessageParam(new ChatCompletionMessage(
      "",
      ChatCompletionRoles.Assistant,
      undefined,
      [{
        id: "call-1",
        type: "function",
        function: { name: "demo", arguments: "{}" },
      }],
    ));

    expect(result).to.deep.equal({
      role: "assistant",
      content: "",
      tool_calls: [{
        id: "call-1",
        type: "function",
        function: { name: "demo", arguments: "{}" },
      }],
    });
  });

  it("requires tool results to retain their provider call id", () => {
    expect(() => toOpenAIChatCompletionMessageParam(new ChatCompletionToolResultMessage(
      "ok",
      ChatCompletionRoles.Tool,
    ))).to.throw("tool_call_id");
  });
});
