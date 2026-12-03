import { expect } from "chai";
import {
  InvalidChatCompletionResponseError,
  validateChatCompletionResponse,
} from "./ChatCompletionResponseValidator.js";

describe("ChatCompletionResponseValidator", () => {
  it("normalizes a provider completion into the canonical contract", () => {
    const completion = validateChatCompletionResponse({
      id: "completion-1",
      object: "provider-specific-value",
      created: 123,
      model: "provider/model",
      choices: [{
        index: 0,
        finish_reason: "stop",
        logprobs: { ignored: true },
        message: { role: "assistant", content: "Hello" },
      }],
      usage: {
        prompt_tokens: 4,
        completion_tokens: 2,
        total_tokens: 6,
      },
      provider_secret_field: "discarded",
    });

    expect(completion).to.deep.equal({
      id: "completion-1",
      object: "chat.completion",
      created: 123,
      model: "provider/model",
      choices: [{
        index: 0,
        finish_reason: "stop",
        logprobs: { ignored: true },
        message: { role: "assistant", content: "Hello" },
      }],
      usage: {
        prompt_tokens: 4,
        completion_tokens: 2,
        total_tokens: 6,
      },
    });
  });

  it('retains provider-reported cached input and reasoning output usage without copying unrelated metadata', () => {
    const completion = validateChatCompletionResponse({
      choices: [{
        index: 0, finish_reason: 'stop',
        message: { role: 'assistant', content: 'Complete' }
      }],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 40,
        total_tokens: 140,
        prompt_tokens_details: { cached_tokens: 60, providerSecret: 'discarded' },
        completion_tokens_details: { reasoning_tokens: 30, providerSecret: 'discarded' },
      }
    });

    expect(completion.usage).to.deep.equal({
      prompt_tokens: 100,
      completion_tokens: 40,
      total_tokens: 140,
      prompt_tokens_details: { cached_tokens: 60 },
      completion_tokens_details: { reasoning_tokens: 30 }
    });
  });

  it("accepts a Foundry text reply that explicitly reports zero tool calls", () => {
    const result = validateChatCompletionResponse({
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Done", tool_calls: [] } }],
    });
    expect(result.choices[0].message).to.deep.equal({ role: "assistant", content: "Done" });
  });

  for (const finishReason of ['length', 'content_filter']) {
    it('retains the ' + finishReason + ' finish reason on partial text with nullable tool calls', () => {
      const { choices: [choice] } = validateChatCompletionResponse({
        choices: [{ index: 0, finish_reason: finishReason, message: { role: 'assistant', content: 'Partial', tool_calls: null } }],
      });
      expect(choice.finish_reason).to.equal(finishReason);
      expect(choice.message).to.deep.equal({ role: 'assistant', content: 'Partial' });
    });
  }

  it("accepts a tool-call completion with null content", () => {
    const completion = validateChatCompletionResponse({
      choices: [{
        index: 0,
        finish_reason: "tool_calls",
        logprobs: null,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "call-1",
            type: "function",
            function: { name: "lookup", arguments: "{\"q\":\"GAIA\"}" },
          }],
        },
      }],
    });

    expect(completion.choices[0].message.tool_calls?.[0].function.name).to.equal("lookup");
  });

  it("normalizes omitted Groq tool-call content to null", () => {
    const completion = validateChatCompletionResponse({
      choices: [{
        index: 0,
        finish_reason: "tool_calls",
        logprobs: null,
        message: {
          role: "assistant",
          tool_calls: [{
            id: "call-groq-1",
            type: "function",
            function: { name: "lookup", arguments: "{\"q\":\"GAIA\"}" },
          }],
        },
      }],
      usage: {
        prompt_tokens: 12,
        completion_tokens: 4,
        total_tokens: 16,
      },
    });

    expect(completion.choices[0].message).to.deep.equal({
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "call-groq-1",
        type: "function",
        function: { name: "lookup", arguments: "{\"q\":\"GAIA\"}" },
      }],
    });
  });

  for (const value of [
    {},
    { choices: [] },
    { choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", tool_calls: null } }] },
    { choices: [{ index: 0, finish_reason: "stop", message: { role: "user", content: "no" } }] },
    {
      choices: [{
        index: 0,
        finish_reason: "tool_calls",
        message: { role: "assistant", content: null, tool_calls: [] }
      }]
    },
    {
      choices: [{
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "x", type: "function", function: { name: "x", arguments: {} } }]
        }
      }]
    },
  ]) {
    it("rejects malformed canonical response data", () => {
      expect(() => validateChatCompletionResponse(value)).to.throw(InvalidChatCompletionResponseError);
    });
  }
});
