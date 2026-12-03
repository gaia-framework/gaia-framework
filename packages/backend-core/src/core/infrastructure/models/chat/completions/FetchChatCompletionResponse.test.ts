import { expect } from "chai";
import assert from 'node:assert/strict';
import { AIExecutionFailure } from "../../../../domain/errors/AIExecutionFailure.js";
import { readFetchChatCompletionResponse } from "./FetchChatCompletionResponse.js";

const validCompletion = JSON.stringify({
  choices: [{
    index: 0,
    finish_reason: "stop",
    logprobs: null,
    message: { role: "assistant", content: "ok" },
  }],
});

describe("readFetchChatCompletionResponse", () => {
  it('recognizes only explicit context rejections and never exposes vendor diagnostics', async () => {
    for (const status of [400, 413]) {
      for (const code of ['context_length_exceeded', 'input_too_long']) {
        await assert.rejects(readFetchChatCompletionResponse(new Response(JSON.stringify({
          error: { code, message: 'private request diagnostics' },
        }), { status })), error => error instanceof AIExecutionFailure
          && error.code === 'llm_context_window_exceeded' && !error.message.includes('private'));
      }
    }

    for (const [status, code] of [[401, 'provider_request_rejected'], [429, 'provider_rate_limited'], [500, 'provider_unavailable']] as const) {
      await assert.rejects(readFetchChatCompletionResponse(new Response(JSON.stringify({
        error: { code: 'context_length_exceeded' },
      }), { status })), error => error instanceof AIExecutionFailure && error.code === code);
    }
  });

  it('keeps malformed and oversized error bodies generic and bounds the body read', async () => {
    for (const body of ['{broken', JSON.stringify({ error: { code: 'max_output_tokens' } }), 'x'.repeat(65537)]) {
      await assert.rejects(readFetchChatCompletionResponse(new Response(body, { status: 400 })),
        error => error instanceof AIExecutionFailure && error.code === 'provider_request_rejected');
    }
    let cancelled = false;
    const response = new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(65537)); },
      cancel() { cancelled = true; },
    }), { status: 413 });

    await assert.rejects(readFetchChatCompletionResponse(response),
      error => error instanceof AIExecutionFailure && error.code === 'provider_request_rejected');
    assert.equal(cancelled, true);
  });

  it('preserves cancellation while reading a rejection body', async () => {
    const cancelled = new DOMException('Cancelled', 'AbortError');
    const response = new Response(new ReadableStream({
      pull(controller) { controller.error(cancelled); },
    }), { status: 400 });

    await assert.rejects(readFetchChatCompletionResponse(response), error => error === cancelled);
  });

  it("parses a successful fetch response before it reaches shared services", async () => {
    const completion = await readFetchChatCompletionResponse(new Response(validCompletion, {
      status: 200,
      headers: { "content-type": "application/json" },
    }));

    expect(completion.object).to.equal("chat.completion");
    expect(completion.choices[0].message.content).to.equal("ok");
  });

  it("classifies rate limiting without exposing the provider body", async () => {
    const response = new Response("provider secret diagnostics", { status: 429 });

    try {
      await readFetchChatCompletionResponse(response);
      expect.fail("Expected a provider failure");
    } catch (error) {
      expect(error).to.be.instanceOf(AIExecutionFailure);
      expect((error as AIExecutionFailure).code).to.equal("provider_rate_limited");
      expect((error as Error).message).not.to.contain("provider secret diagnostics");
    }
  });

  it("rejects malformed JSON as a sanitized provider response failure", async () => {
    try {
      await readFetchChatCompletionResponse(new Response("{not-json", { status: 200 }));
      expect.fail("Expected an invalid response failure");
    } catch (error) {
      expect(error).to.be.instanceOf(AIExecutionFailure);
      expect((error as AIExecutionFailure).code).to.equal("provider_request_rejected");
      expect((error as Error).message).not.to.contain("not-json");
    }
  });

  it("rejects a response whose declared size exceeds the boundary", async () => {
    try {
      await readFetchChatCompletionResponse(new Response(validCompletion, {
        status: 200,
        headers: { "content-length": String(4 * 1024 * 1024 + 1) },
      }));
      expect.fail("Expected an oversized response failure");
    } catch (error) {
      expect(error).to.be.instanceOf(AIExecutionFailure);
      expect((error as AIExecutionFailure).category).to.equal("request_rejected");
    }
  });
});
