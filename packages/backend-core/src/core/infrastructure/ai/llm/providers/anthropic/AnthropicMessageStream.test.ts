import { expect } from "chai";
import type Anthropic from "@anthropic-ai/sdk";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import {
  AnthropicMessageStream,
  projectAnthropicMessageStream,
} from "./AnthropicMessageStream.js";

describe("Anthropic message stream projection", () => {
  it("projects text and visible thinking while keeping signatures and tool JSON private", async () => {
    const finalMessage = message([
      { type: "thinking", thinking: "Check the weather.", signature: "opaque-signature" },
      {
        type: "tool_use",
        id: "tool-weather",
        name: "get_current_weather",
        input: { location: "Monroe, MI" },
        caller: { type: "direct" },
      },
      { type: "text", text: "It is cloudy.", citations: null },
    ], "tool_use");
    const stream = fakeStream([
      { type: "message_start", message: { ...finalMessage, content: [], stop_reason: null } },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "", signature: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "Check the weather." },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "opaque-signature" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "tool_use",
          id: "tool-weather",
          name: "get_current_weather",
          input: {},
          caller: { type: "direct" },
        },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"location":"Monroe, MI"}' },
      },
      { type: "content_block_stop", index: 1 },
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "text", text: "", citations: null },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "It is " },
      },
      { type: "ping" } as never,
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "cloudy." },
      },
      { type: "content_block_stop", index: 2 },
      messageDelta("tool_use"),
      { type: "message_stop" },
    ], finalMessage);

    const updates = await collect(projectAnthropicMessageStream(stream, "gaia_text_1"));

    expect(updates.map(update => update.kind)).to.deep.equal([
      "reasoning_delta",
      "reasoning_done",
      "tool_call",
      "text_delta",
      "text_delta",
      "completed",
    ]);
    expect(updates[0]).to.deep.include({
      contentItemId: "anthropic_message-1_reasoning_0",
      delta: "Check the weather.",
    });
    expect(updates[1]).to.deep.include({
      contentItemId: "anthropic_message-1_reasoning_0",
      text: "Check the weather.",
    });
    expect(JSON.stringify(updates.slice(0, -1))).not.to.include("opaque-signature");
    expect(JSON.stringify(updates.slice(0, -1))).not.to.include("Monroe, MI");
    expect(updates.at(-1)).to.deep.equal({ kind: "completed", message: finalMessage });
  });

  it("ignores unknown future event types", async () => {
    const finalMessage = message([{ type: "text", text: "Hello", citations: null }]);
    const stream = fakeStream([
      { type: "message_start", message: { ...finalMessage, content: [], stop_reason: null } },
      { type: "future_event", value: "ignored" } as never,
      messageDelta("end_turn"),
      { type: "message_stop" },
    ], finalMessage);

    expect(await collect(projectAnthropicMessageStream(stream, "gaia_text_1")))
      .to.deep.equal([{ kind: "completed", message: finalMessage }]);
  });

  it("rejects a stream without its terminal event", async () => {
    const finalMessage = message([{ type: "text", text: "Partial", citations: null }]);
    const stream = fakeStream([
      { type: "message_start", message: { ...finalMessage, content: [], stop_reason: null } },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Partial" },
      },
    ], finalMessage);

    try {
      await collect(projectAnthropicMessageStream(stream, "gaia_text_1"));
      expect.fail("Expected incomplete Anthropic stream failure");
    } catch (error) {
      expect(error).to.be.instanceOf(LLMResponseIncompleteError);
    }
  });

  it("preserves cancellation from the SDK stream", async () => {
    const abortError = Object.assign(new Error("cancelled"), { name: "AbortError" });
    const stream: AnthropicMessageStream = {
      currentMessage: undefined,
      abort() {},
      async finalMessage() {
        throw abortError;
      },
      [Symbol.asyncIterator]() {
        return {
          next: async () => Promise.reject(abortError),
        };
      },
    };

    try {
      await collect(projectAnthropicMessageStream(stream, "gaia_text_1"));
      expect.fail("Expected cancellation");
    } catch (error) {
      expect(error).to.equal(abortError);
    }
  });
});

function fakeStream(
  events: readonly Anthropic.Messages.MessageStreamEvent[],
  finalMessage: Anthropic.Messages.Message,
): AnthropicMessageStream {
  return {
    currentMessage: finalMessage,
    abort() {},
    async finalMessage() {
      return finalMessage;
    },
    async *[Symbol.asyncIterator]() {
      yield* events;
    },
  };
}

function message(
  content: Anthropic.Messages.ContentBlock[],
  stopReason: Anthropic.Messages.StopReason = "end_turn",
): Anthropic.Messages.Message {
  return {
    id: "message-1",
    container: null,
    type: "message",
    diagnostics: null,
    role: "assistant",
    model: "claude-sonnet-4-6",
    content,
    stop_details: null,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      cache_creation: null,
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      inference_geo: null,
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: "standard",
      speed: null,
    },
  };
}

function messageDelta(
  stopReason: Anthropic.Messages.StopReason,
): Anthropic.Messages.MessageStreamEvent {
  return {
    type: "message_delta",
    delta: {
      container: null,
      stop_details: null,
      stop_reason: stopReason,
      stop_sequence: null,
    },
    usage: {
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      input_tokens: null,
      output_tokens: 1,
      output_tokens_details: null,
      server_tool_use: null,
    },
  };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of stream) values.push(value);
  return values;
}
