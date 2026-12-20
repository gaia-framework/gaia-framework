import { expect } from "chai";
import assert from "node:assert/strict";
import sinon from "sinon";
import { LMStudioResponsesClient } from "./LMStudioResponsesClient.js";
import { chatCompletionUsage } from "../../../../services/chat/ProviderRequestUsage.js";
import { validateChatCompletionResponse } from "../../../../models/chat/completions/ChatCompletionResponseValidator.js";

describe("LMStudioResponsesClient", () => {
  afterEach(() => sinon.restore());

  for (const nativeUsage of [
    undefined,
    {},
    { input_tokens: 0 },
    { output_tokens: 0 },
    { input_tokens: 10 },
    { output_tokens: 5 },
    { total_tokens: 15 },
    { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    { input_tokens: 10, output_tokens: 5 },
    { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  ]) {
    it(`preserves known and unknown buffered usage for ${JSON.stringify(nativeUsage)}`, async () => {
      sinon.stub(globalThis, "fetch").resolves(json({
        status: "completed",
        output: [{
          type: "message",
          content: [{ type: "output_text", text: "done" }],
        }],
        usage: nativeUsage,
      }));

      const result = await createClient().complete({
        providerModel: "google/gemma-4-12b",
        messages: [{ role: "user", content: "inspect" }],
        disableRetries: true,
        settings: { maxTokens: 123 },
      });
      const usage = chatCompletionUsage(validateChatCompletionResponse(result).usage);
      const completeUsage = nativeUsage?.input_tokens !== undefined && nativeUsage.output_tokens !== undefined;

      expect(usage.inputTokens).to.equal(completeUsage ? nativeUsage?.input_tokens : undefined);
      expect(usage.outputTokens).to.equal(completeUsage ? nativeUsage?.output_tokens : undefined);
      expect(result.usage?.total_tokens).to.equal(
        completeUsage
          ? nativeUsage.total_tokens ?? nativeUsage.input_tokens! + nativeUsage.output_tokens!
          : undefined,
      );
    });
  }

  it("uses Responses input items and normalizes reasoning and tool calls", async () => {
    let requestBody: any;
    sinon.stub(globalThis, "fetch").callsFake(async (input, init) => {
      expect(String(input)).to.equal("http://localhost:1234/v1/responses");
      requestBody = JSON.parse(String(init?.body));
      return json({
        id: "resp_1",
        created_at: 123,
        status: "completed",
        model: "google/gemma-4-12b",
        output: [
          {
            type: "reasoning",
            content: [{ type: "reasoning_text", text: "checking" }],
          },
          {
            type: "function_call",
            id: "fc_1",
            call_id: "call_1",
            name: "lookup",
            arguments: '{"value":"alpha"}',
          },
        ],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      });
    });
    const client = createClient();

    const result = await client.complete({
      providerModel: "google/gemma-4-12b",
      messages: [
        { role: "user", content: "inspect" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{
            id: "prior_call",
            type: "function",
            function: { name: "lookup", arguments: '{"value":"prior"}' },
          }],
        },
        {
          role: "tool",
          tool_call_id: "prior_call",
          content: '{"result":"done"}',
        },
      ],
      tools: [{ name: "lookup" }],
      settings: {
        temperature: 0.2,
        maxTokens: 123,
        topP: 0.8,
        frequencyPenalty: 0.1,
        presencePenalty: 0.2,
        reasoningEffort: "low",
      },
    });

    expect(requestBody).to.deep.include({
      model: "google/gemma-4-12b",
      stream: false,
      store: false,
      temperature: 0.2,
      max_output_tokens: 123,
      top_p: 0.8,
      frequency_penalty: 0.1,
      presence_penalty: 0.2,
      reasoning: { effort: "low" },
    });
    expect(requestBody.input.map((item: any) => item.type ?? item.role))
      .to.deep.equal(["user", "function_call", "function_call_output"]);
    expect(requestBody.tools[0]).to.deep.include({
      type: "function",
      name: "lookup",
      strict: false,
    });
    expect((result.choices[0].message as any).reasoning).to.equal("checking");
    expect(result.choices[0].finish_reason).to.equal("tool_calls");
    expect(result.choices[0].message.tool_calls?.[0].id).to.equal("call_1");
  });

  it("normalizes Responses SSE reasoning, content, tools, and completion", async () => {
    sinon.stub(globalThis, "fetch").resolves(sse([
      {
        type: "response.reasoning_text.delta",
        delta: "why",
      },
      {
        type: "response.output_text.delta",
        delta: "hello",
      },
      {
        type: "response.output_item.added",
        output_index: 1,
        item: {
          type: "function_call",
          id: "fc_1",
          call_id: "call_1",
          name: "lookup",
          arguments: "",
        },
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 1,
        delta: '{"value":1}',
      },
      {
        type: "response.output_item.added",
        output_index: 3,
        item: {
          type: "function_call",
          id: "fc_2",
          call_id: "call_2",
          name: "lookup",
          arguments: "",
        },
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 3,
        delta: '{"value":2}',
      },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            {
              type: "function_call",
              call_id: "call_1",
              name: "lookup",
              arguments: '{"value":1}',
            },
            {
              type: "function_call",
              call_id: "call_2",
              name: "lookup",
              arguments: '{"value":2}',
            },
          ],
        },
      },
    ]));
    const stream = await createClient().stream({
      providerModel: "google/gemma-4-12b",
      messages: [{ role: "user", content: "inspect" }],
    });

    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk as any);

    expect(chunks[0].choices[0].delta.reasoning).to.equal("why");
    expect(chunks[1].choices[0].delta.content).to.equal("hello");
    expect(chunks[2].choices[0].delta.tool_calls[0].id).to.equal("call_1");
    expect(chunks[2].choices[0].delta.tool_calls[0].index).to.equal(0);
    expect(chunks[3].choices[0].delta.tool_calls[0].function.arguments)
      .to.equal('{"value":1}');
    expect(chunks[3].choices[0].delta.tool_calls[0].index).to.equal(0);
    expect(chunks[4].choices[0].delta.tool_calls[0].id).to.equal("call_2");
    expect(chunks[4].choices[0].delta.tool_calls[0].index).to.equal(1);
    expect(chunks[5].choices[0].delta.tool_calls[0].function.arguments)
      .to.equal('{"value":2}');
    expect(chunks[5].choices[0].delta.tool_calls[0].index).to.equal(1);
    expect(chunks[6].choices[0].finish_reason).to.equal("tool_calls");
  });

  it("cancels the unread provider stream after an early terminal exit", async () => {
    const cancel = sinon.stub();
    sinon.stub(globalThis, "fetch").resolves(openSse([
      { type: "response.output_text.delta", delta: "done" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [{
            type: "message",
            content: [{ type: "output_text", text: "done" }],
          }],
        },
      },
    ], cancel));
    const stream = await createClient().stream({
      providerModel: "google/gemma-4-12b",
      messages: [{ role: "user", content: "inspect" }],
    });

    for await (const chunk of stream) {
      if ((chunk as any).choices[0].finish_reason === "stop") break;
    }

    expect(cancel.calledOnce).to.equal(true);
  });

  it("does not cancel a provider stream consumed through normal EOF", async () => {
    const cancel = sinon.stub();
    sinon.stub(globalThis, "fetch").resolves(closedSse([
      { type: "response.output_text.delta", delta: "done" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [{
            type: "message",
            content: [{ type: "output_text", text: "done" }],
          }],
        },
      },
    ], cancel));
    const stream = await createClient().stream({
      providerModel: "google/gemma-4-12b",
      messages: [{ role: "user", content: "inspect" }],
    });

    for await (const _chunk of stream) {
      // Consume through provider EOF so no cancellation is necessary.
    }

    expect(cancel.called).to.equal(false);
  });

  it("preserves malformed-stream errors when cancellation cleanup fails", async () => {
    sinon.stub(globalThis, "fetch").resolves(openTextStream(
      "data: {not-json}\n",
      () => {
        throw new Error("cleanup failed");
      },
      "text/event-stream",
    ));
    const stream = await createClient().stream({
      providerModel: "google/gemma-4-12b",
      messages: [{ role: "user", content: "inspect" }],
    });

    await expectRejected(consume(stream), "malformed response stream");
  });

  it("accepts SSE data with no optional space and flushes the final unterminated line", async () => {
    const contentEvent = JSON.stringify({
      type: "response.output_text.delta",
      delta: "hello",
    });
    const terminalEvent = JSON.stringify({
      type: "response.completed",
      response: { status: "completed" },
    });
    sinon.stub(globalThis, "fetch").resolves(new Response(
      `data:${contentEvent}\r\ndata: [DONE]\r\ndata: ${terminalEvent}`,
      {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      },
    ));
    const stream = await createClient().stream({
      providerModel: "google/gemma-4-12b",
      messages: [{ role: "user", content: "inspect" }],
      requireCompleteOutput: true,
    });

    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk as any);

    expect(chunks).to.have.length(2);
    expect(chunks[0].choices[0].delta.content).to.equal("hello");
    expect(chunks[1].choices[0].finish_reason).to.equal("stop");
  });

  for (const reason of ["max_output_tokens", "content_filter", undefined]) {
    it(`distinguishes incomplete responses with reason ${reason} in both transports`, async () => {
      const partial = {
        id: "resp_1",
        status: "incomplete",
        incomplete_details: { reason },
        output: [{
          type: "message",
          content: [{ type: "output_text", text: "partial" }],
        }],
      };
      const fetch = sinon.stub(globalThis, "fetch");
      fetch.onFirstCall().resolves(json(partial));
      fetch.onSecondCall().resolves(sse([{ type: "response.incomplete", response: partial }]));

      const request = {
        providerModel: "google/gemma-4-12b",
        messages: [{ role: "user" as const, content: "inspect" }],
        requireCompleteOutput: true,
      };
      const expected = { outputLimitReached: reason === "max_output_tokens" };

      await assert.rejects(createClient().complete(request), expected);
      await assert.rejects(consume(await createClient().stream(request)), expected);
    });
  }
});

function createClient(): LMStudioResponsesClient {
  const schema = {
    name: "lookup",
    description: "test",
    parameters: { type: "object" },
  };
  return new LMStudioResponsesClient(
    {
      baseUrl: "http://localhost:1234",
      requestTimeoutMs: 1_000,
      maximumRetries: 0,
    },
    {
      toTools: (references?: Array<{ name: string }> | null) =>
        (references ?? []).map(() => ({ type: "function", function: schema })),
      getSchemasForTools: (references?: Array<{ name: string }> | null) =>
        (references ?? []).map(() => schema),
    } as any,
    loggerStub() as any,
  );
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function sse(values: unknown[]): Response {
  return new Response(
    values.map((value) => `data: ${JSON.stringify(value)}\n\n`).join(""),
    {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    },
  );
}

function openSse(values: unknown[], cancel: sinon.SinonStub): Response {
  return openTextStream(
    values.map((value) => `data: ${JSON.stringify(value)}\n\n`).join(""),
    cancel,
    "text/event-stream",
  );
}

function closedSse(values: unknown[], cancel: sinon.SinonStub): Response {
  const encoded = new TextEncoder().encode(
    values.map((value) => `data: ${JSON.stringify(value)}\n\n`).join(""),
  );
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
    cancel,
  }), {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function openTextStream(
  value: string,
  cancel: (reason?: unknown) => void | PromiseLike<void>,
  contentType: string,
): Response {
  const encoded = new TextEncoder().encode(value);
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
    },
    cancel,
  }), {
    status: 200,
    headers: { "Content-Type": contentType },
  });
}

function loggerStub() {
  return {
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
    debug: sinon.stub(),
  };
}

async function expectRejected(
  promise: Promise<unknown>,
  message: string,
): Promise<void> {
  try {
    await promise;
    expect.fail("Expected promise to reject");
  } catch (error) {
    expect(String(error)).to.contain(message);
  }
}

async function consume(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const _chunk of stream) {
    // Consume the provider stream so terminal validation runs.
  }
}
