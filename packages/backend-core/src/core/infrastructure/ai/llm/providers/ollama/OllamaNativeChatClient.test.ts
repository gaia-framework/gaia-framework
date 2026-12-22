import { expect } from "chai";
import assert from "node:assert/strict";
import sinon from "sinon";
import { OllamaNativeChatClient } from "./OllamaNativeChatClient.js";
import { chatCompletionUsage } from "../../../../services/chat/ProviderRequestUsage.js";
import { validateChatCompletionResponse } from "../../../../models/chat/completions/ChatCompletionResponseValidator.js";

describe("OllamaNativeChatClient", () => {
  afterEach(() => sinon.restore());

  for (const counts of [
    {},
    { prompt_eval_count: 0 },
    { eval_count: 0 },
    { prompt_eval_count: 10 },
    { eval_count: 5 },
    { prompt_eval_count: 0, eval_count: 0 },
    { prompt_eval_count: 10, eval_count: 5 },
  ]) {
    it(`preserves known and unknown buffered usage for ${JSON.stringify(counts)}`, async () => {
      sinon.stub(globalThis, "fetch").resolves(json({
        message: { role: "assistant", content: "done" },
        done: true,
        ...counts,
      }));

      const result = await createClient().complete({
        providerModel: "gemma4:12b",
        messages: [{ role: "user", content: "inspect" }],
        disableRetries: true,
        settings: { maxTokens: 123 },
      });
      const usage = chatCompletionUsage(validateChatCompletionResponse(result).usage);
      const completeUsage = counts.prompt_eval_count !== undefined && counts.eval_count !== undefined;

      expect(usage.inputTokens).to.equal(completeUsage ? counts.prompt_eval_count : undefined);
      expect(usage.outputTokens).to.equal(completeUsage ? counts.eval_count : undefined);
      expect(result.usage?.total_tokens).to.equal(
        counts.prompt_eval_count !== undefined && counts.eval_count !== undefined
          ? counts.prompt_eval_count + counts.eval_count
          : undefined,
      );
    });
  }

  it("uses native chat messages, reasoning, tools, images, and settings", async () => {
    let requestBody: any;

    sinon.stub(globalThis, "fetch").callsFake(async (input, init) => {
      expect(String(input)).to.equal("http://localhost:11434/api/chat");
      requestBody = JSON.parse(String(init?.body));

      return json({
        model: "gemma4:12b",
        created_at: "2026-07-25T00:00:00Z",
        message: {
          role: "assistant",
          content: "",
          thinking: "checking",
          tool_calls: [{
            id: "call_1",
            function: {
              index: 0,
              name: "lookup",
              arguments: { value: "alpha" },
            },
          }],
        },
        done: true,
        done_reason: "stop",
        prompt_eval_count: 10,
        eval_count: 5,
      });
    });

    const client = createClient();

    const result = await client.complete({
      providerModel: "gemma4:12b",
      messages: [{
        role: "user",
        content: [
          { type: "text", text: "inspect" },
          {
            type: "image_url",
            image_url: { url: "data:image/webp;base64,AAAA" },
          },
        ],
      }],
      tools: [{ name: "lookup" }],
      settings: {
        temperature: 0.2,
        maxTokens: 123,
        topP: 0.8,
        reasoningEffort: "none",
      },
    });

    expect(requestBody).to.deep.include({
      model: "gemma4:12b",
      stream: false,
      think: false,
      options: { temperature: 0.2, num_predict: 123, top_p: 0.8 },
    });
    expect(requestBody.messages[0]).to.deep.equal({
      role: "user",
      content: "inspect",
      images: ["AAAA"],
    });
    expect(requestBody.tools[0].function.name).to.equal("lookup");
    expect((result.choices[0].message as any).reasoning).to.equal("checking");
    expect(result.choices[0].finish_reason).to.equal("tool_calls");
    expect(result.choices[0].message.tool_calls?.[0]).to.deep.include({
      id: "call_1",
      type: "function",
    });
  });

  it("assigns distinct fallback tool-call IDs to separate completion turns", async () => {
    sinon.stub(globalThis, "fetch").callsFake(async () => json({
      message: {
        role: "assistant", content: "",
        tool_calls: [{ function: { name: "lookup", arguments: { value: "alpha" } } }],
      },
      done: true,
    }));

    const client = createClient();
    const request = { providerModel: "gemma4:12b", messages: [] };
    const first = await client.complete(request);
    const second = await client.complete(request);
    const firstId = first.choices[0].message.tool_calls?.[0].id;
    const secondId = second.choices[0].message.tool_calls?.[0].id;

    expect(firstId).to.be.a("string");
    expect(secondId).to.be.a("string").and.not.equal(firstId);
  });

  it("keeps streamed fallback IDs stable within a turn and distinct across turns", async () => {
    const toolCallChunk = (index: number) => ({
      message: {
        role: "assistant", content: "",
        tool_calls: [{ function: { index, name: "lookup", arguments: { value: "alpha" } } }],
      },
      done: false,
    });

    sinon.stub(globalThis, "fetch").callsFake(async () => ndjson([
      toolCallChunk(0), toolCallChunk(1), toolCallChunk(0),
      { message: { role: "assistant", content: "" }, done: true },
    ]));

    const client = createClient();
    const idsByTurn: (string | undefined)[][] = [];

    for (let turn = 0; turn < 2; turn += 1) {
      const ids: (string | undefined)[] = [];
      const stream = await client.stream({ providerModel: "gemma4:12b", messages: [] });

      for await (const chunk of stream) {
        ids.push(...(chunk.choices[0].delta.tool_calls ?? []).map(call => call.id));
      }

      expect(ids).to.have.length(3);
      expect(ids[0]).to.be.a("string").and.equal(ids[2]);
      expect(ids[1]).to.be.a("string").and.not.equal(ids[0]);
      idsByTurn.push(ids);
    }

    expect(idsByTurn[1][0]).not.to.equal(idsByTurn[0][0]);
  });

  it("normalizes native NDJSON and preserves terminal tool-call semantics", async () => {
    sinon.stub(globalThis, "fetch").resolves(ndjson([
      {
        model: "gemma4:12b",
        message: { role: "assistant", content: "", thinking: "why" },
        done: false,
      },
      {
        model: "gemma4:12b",
        message: {
          role: "assistant",
          content: "",
          tool_calls: [{
            id: "call_1",
            function: { index: 0, name: "lookup", arguments: { value: 1 } },
          }],
        },
        done: false,
      },
      {
        model: "gemma4:12b",
        message: { role: "assistant", content: "" },
        done: true,
        done_reason: "stop",
      },
    ]));

    const stream = await createClient().stream({
      providerModel: "gemma4:12b",
      messages: [{ role: "user", content: "inspect" }],
      outputFormat: "json_object",
    });

    const chunks = [];

    for await (const chunk of stream) chunks.push(chunk as any);

    expect(chunks[0].choices[0].delta.reasoning).to.equal("why");
    expect(chunks[1].choices[0].delta.tool_calls[0].function.arguments)
      .to.equal('{"value":1}');
    expect(chunks[2].choices[0].finish_reason).to.equal("tool_calls");
  });

  it("cancels the unread provider stream after an early terminal exit", async () => {
    const cancel = sinon.stub();

    sinon.stub(globalThis, "fetch").resolves(openNdjson([{
      model: "gemma4:12b",
      message: { role: "assistant", content: "done" },
      done: true,
      done_reason: "stop",
    }], cancel));

    const stream = await createClient().stream({
      providerModel: "gemma4:12b",
      messages: [{ role: "user", content: "inspect" }],
    });

    for await (const chunk of stream) {
      if ((chunk as any).choices[0].finish_reason === "stop") break;
    }

    expect(cancel.calledOnce).to.equal(true);
  });

  it("does not cancel a provider stream consumed through normal EOF", async () => {
    const cancel = sinon.stub();

    sinon.stub(globalThis, "fetch").resolves(closedNdjson([{
      model: "gemma4:12b",
      message: { role: "assistant", content: "done" },
      done: true,
      done_reason: "stop",
    }], cancel));

    const stream = await createClient().stream({
      providerModel: "gemma4:12b",
      messages: [{ role: "user", content: "inspect" }],
    });

    await consume(stream);

    expect(cancel.called).to.equal(false);
  });

  it("preserves malformed-stream errors when cancellation cleanup fails", async () => {
    sinon.stub(globalThis, "fetch").resolves(openTextStream(
      "{not-json}\n",
      () => {
        throw new Error("cleanup failed");
      },
    ));

    const stream = await createClient().stream({
      providerModel: "gemma4:12b",
      messages: [{ role: "user", content: "inspect" }],
    });

    await expectRejected(consume(stream), "malformed stream");
  });

  it("associates multiple tool results with their native Ollama tool names", async () => {
    let requestBody: any;

    sinon.stub(globalThis, "fetch").callsFake(async (_input, init) => {
      requestBody = JSON.parse(String(init?.body));

      return json({
        model: "gemma4:12b",
        message: { role: "assistant", content: "done" },
        done: true,
        done_reason: "stop",
      });
    });

    const client = createClient();

    await client.complete({
      providerModel: "gemma4:12b",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_weather",
              type: "function",
              function: { name: "get_weather", arguments: "{}" },
            },
            {
              id: "call_time",
              type: "function",
              function: { name: "get_time", arguments: "{}" },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_weather", content: "sunny" },
        { role: "tool", tool_call_id: "call_time", content: "noon" },
      ],
    });

    expect(requestBody.messages[1]).to.deep.equal({
      role: "tool",
      content: "sunny",
      tool_name: "get_weather",
    });
    expect(requestBody.messages[2]).to.deep.equal({
      role: "tool",
      content: "noon",
      tool_name: "get_time",
    });
  });

  it("rejects malformed streamed JSON object output", async () => {
    sinon.stub(globalThis, "fetch").resolves(ndjson([
      {
        model: "gemma4:12b",
        message: { role: "assistant", content: "{\"ok\":" },
        done: false,
      },
      {
        model: "gemma4:12b",
        message: { role: "assistant", content: "not-json}" },
        done: true,
        done_reason: "stop",
      },
    ]));

    const stream = await createClient().stream({
      providerModel: "gemma4:12b",
      messages: [{ role: "user", content: "return JSON" }],
      outputFormat: "json_object",
    });

    await expectRejected(consume(stream), "invalid JSON object output");
  });

  it("fails closed for required output exhausted by the model", async () => {
    const partial = {
      model: "gemma4:12b",
      message: { role: "assistant", content: "partial" },
      done: true,
      done_reason: "length",
    };
    const fetch = sinon.stub(globalThis, "fetch");
    fetch.onFirstCall().resolves(json(partial));
    fetch.onSecondCall().resolves(ndjson([partial]));

    const request = {
      providerModel: "gemma4:12b",
      messages: [{ role: "user" as const, content: "inspect" }],
      requireCompleteOutput: true,
    };

    await assert.rejects(createClient().complete(request), { outputLimitReached: true });
    await assert.rejects(consume(await createClient().stream(request)), { outputLimitReached: true });
  });

  it("never treats a truncated tool call as a completed tool request", async () => {
    sinon.stub(globalThis, "fetch").resolves(json({
      model: "gemma4:12b",
      message: { role: "assistant", content: "", tool_calls: [{ function: { name: "lookup", arguments: {} } }] },
      done: true,
      done_reason: "length",
    }));

    await assert.rejects(createClient().complete({
      providerModel: "gemma4:12b",
      messages: [{ role: "user", content: "inspect" }],
    }), { outputLimitReached: true });
  });
});

function createClient(): OllamaNativeChatClient {
  return new OllamaNativeChatClient(
    {
      baseUrl: "http://localhost:11434",
      requestTimeoutMs: 1_000,
      maximumRetries: 0,
    },
    {
      toTools: (references?: Array<{ name: string }> | null) =>
        (references ?? []).map((reference) => ({
          type: "function",
          function: {
            name: reference.name,
            description: "test",
            parameters: { type: "object" },
          },
        })),
    } as any,
    { getImageBase64FromUrl: sinon.stub() } as any,
    loggerStub() as any,
  );
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function ndjson(values: unknown[]): Response {
  return new Response(values.map((value) => JSON.stringify(value)).join("\n"), {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

function openNdjson(values: unknown[], cancel: sinon.SinonStub): Response {
  return openTextStream(
    `${values.map((value) => JSON.stringify(value)).join("\n")}\n`,
    cancel,
  );
}

function closedNdjson(values: unknown[], cancel: sinon.SinonStub): Response {
  const encoded = new TextEncoder().encode(
    values.map((value) => JSON.stringify(value)).join("\n"),
  );
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
    cancel,
  }), {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

function openTextStream(
  value: string,
  cancel: (reason?: unknown) => void | PromiseLike<void>,
): Response {
  const encoded = new TextEncoder().encode(value);
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
    },
    cancel,
  }), {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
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
