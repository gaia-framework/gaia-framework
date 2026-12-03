import assert from "node:assert/strict";
import sinon from "sinon";
import { GoogleGenAI } from "@google/genai";
import { googleRequestRetryOptions } from "./GoogleRequestRetry.js";
import { buildGoogleTokenCountRequest } from "./GoogleTokenCountRequest.js";

describe("Google rejected-request retries", () => {
  afterEach(() => sinon.restore());

  for (const streaming of [false, true]) {
    it(`retries503 before ${streaming ? "streamed" : "buffered"} SDK generation without changing the request`, async () => {
      const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>();
      transport.onFirstCall().resolves(unavailable());
      transport.onSecondCall().resolves(success(streaming));
      const policy = fixture(transport);
      const client = new GoogleGenAI({ apiKey: "fixture-key" });
      const request = { model: "gemini-3.5-flash", contents: "Retain exact task facts.",
        config: { httpOptions: policy.httpOptions } };

      if (streaming) {
        const chunks = [];
        for await (const chunk of await client.models.generateContentStream(request)) chunks.push(chunk);
        assert.equal(chunks[0].text, "done");
      } else {
        assert.equal((await client.models.generateContent(request)).text, "done");
      }

      assert.equal(transport.callCount, 2);
      assert.equal(transport.firstCall.args[1]?.body, transport.secondCall.args[1]?.body);
      assert.deepEqual(policy.delays, [1100]);
    });
  }

  it("retries SDK counting while retaining the full extraBody envelope", async () => {
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>();
    transport.onFirstCall().resolves(unavailable());
    transport.onSecondCall().resolves(new Response(JSON.stringify({ totalTokens: 321 })));
    const policy = fixture(transport);
    const request = buildGoogleTokenCountRequest("gemini-3.5-flash", [{ role: "user", parts: [{ text: "Exact source" }] }],
      { instructions: "Preserve all constraints.", tools: [] });
    request.config!.httpOptions = { ...request.config!.httpOptions, ...policy.httpOptions };

    assert.equal((await new GoogleGenAI({ apiKey: "fixture-key" }).models.countTokens(request)).totalTokens, 321);
    const body = JSON.parse(String(transport.secondCall.args[1]?.body));
    assert.deepEqual(Object.keys(body), ["generateContentRequest"]);
    assert.equal(body.generateContentRequest.contents[0].parts[0].text, "Exact source");
    assert.equal(transport.firstCall.args[1]?.body, transport.secondCall.args[1]?.body);
  });

  it("stops after three responses and returns the last actual503 to the SDK", async () => {
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().callsFake(async () => unavailable());
    const policy = fixture(transport);
    const client = new GoogleGenAI({ apiKey: "fixture-key" });

    await assert.rejects(client.models.generateContent({ model: "gemini-3.5-flash", contents: "task",
      config: { httpOptions: policy.httpOptions } }), { status: 503 });

    assert.equal(transport.callCount, 3);
    assert.deepEqual(policy.delays, [1100, 2200]);
  });

  for (const status of [400, 401, 429, 500, 502, 504]) {
    it(`does not retry HTTP${status}`, async () => {
      const response = new Response(null, { status });
      const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().resolves(response);
      assert.equal(await fixture(transport).httpOptions.fetch!("https://example.test", {}), response);
      assert.equal(transport.callCount, 1);
    });
  }

  it("does not retry ambiguous transport errors", async () => {
    const error = new TypeError("Connection interrupted");
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().rejects(error);
    await assert.rejects(fixture(transport).httpOptions.fetch!("https://example.test", {}), error);
    assert.equal(transport.callCount, 1);
  });

  it("never reopens an accepted SDK stream after partial output fails", async () => {
    let reads = 0;
    const response = new Response(new ReadableStream({ pull(controller) {
      if (reads++ === 0) controller.enqueue(new TextEncoder().encode(sse("partial")));
      else controller.error(new TypeError("Stream interrupted"));
    } }));
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().resolves(response);
    const client = new GoogleGenAI({ apiKey: "fixture-key" });
    const stream = await client.models.generateContentStream({ model: "gemini-3.5-flash", contents: "task",
      config: { httpOptions: fixture(transport).httpOptions } });
    const output: (string | undefined)[] = [];
    await assert.rejects(async () => { for await (const chunk of stream) output.push(chunk.text); });
    assert.deepEqual(output, ["partial"]);
    assert.equal(transport.callCount, 1);
  });

  for (const [header, expected] of [["3", 3000], ["Wed, 21 Oct 2026 00:00:04 GMT", 4000], ["invalid", 1100]] as const) {
    it(`honors Retry-After ${header}`, async () => {
      const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>();
      transport.onFirstCall().resolves(unavailable(header));
      transport.onSecondCall().resolves(success(false));
      const policy = fixture(transport);
      await policy.httpOptions.fetch!("https://example.test", {});
      assert.deepEqual(policy.delays, [expected]);
    });
  }

  it("returns the original503 when Retry-After cannot fit the admission window", async () => {
    const response = unavailable("11");
    const cancel = sinon.spy(response.body!, "cancel");
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().resolves(response);
    const policy = fixture(transport);
    assert.equal(await policy.httpOptions.fetch!("https://example.test", {}), response);
    assert.equal(transport.callCount, 1);
    assert.deepEqual(policy.delays, []);
    sinon.assert.notCalled(cancel);
  });

  it("does not admit a retry after an unexpectedly delayed timer", async () => {
    const response = unavailable();
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().resolves(response);
    let now = 0;
    const options = googleRequestRetryOptions({ fetch: transport, now: () => now, random: () => 0,
      delay: async () => { now = 10_001; } });
    assert.equal(await options.fetch!("https://example.test", {}), response);
    assert.equal(transport.callCount, 1);
  });

  it("keeps SDK503 normalization when admission expires after backoff", async () => {
    const response = unavailable();
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().resolves(response);
    let now = 0;
    const options = googleRequestRetryOptions({ fetch: transport, now: () => now, random: () => 0,
      delay: async () => { now = 10_001; } });
    const client = new GoogleGenAI({ apiKey: "fixture-key" });
    await assert.rejects(client.models.generateContent({ model: "gemini-3.5-flash", contents: "task",
      config: { httpOptions: options } }), { status: 503 });
    assert.equal(transport.callCount, 1);
  });

  it("admits the retry before cleanup advances the clock beyond its window", async () => {
    let now = 0;
    const admissions: number[] = [];
    const response = new Response(new ReadableStream({ cancel: () => { now = 10_001; } }), { status: 503 });
    const transport: typeof fetch = async () => {
      admissions.push(now);
      return admissions.length === 1 ? response : success(false);
    };
    const options = googleRequestRetryOptions({ fetch: transport, now: () => now, random: () => 0,
      delay: async () => undefined });
    assert.equal((await options.fetch!("https://example.test", {})).status, 200);
    assert.deepEqual(admissions, [0, 0]);
    assert.equal(now, 10_001);
  });

  it("does not wait for hung response cleanup before completing a successful retry", async () => {
    const response = new Response(new ReadableStream({ cancel: () => new Promise<void>(() => undefined) }), { status: 503 });
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>();
    transport.onFirstCall().resolves(response);
    transport.onSecondCall().resolves(success(false));
    assert.equal((await fixture(transport).httpOptions.fetch!("https://example.test", {})).status, 200);
    assert.equal(transport.callCount, 2);
  });

  it("never waits for hung cleanup when caller cancellation interrupts backoff", async () => {
    const clock = sinon.useFakeTimers();
    const controller = new AbortController();
    const response = new Response(new ReadableStream({ cancel: () => new Promise<void>(() => undefined) }), { status: 503 });
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().resolves(response);
    const options = googleRequestRetryOptions({ fetch: transport });
    const rejected = assert.rejects(options.fetch!("https://example.test", { signal: controller.signal }), { name: "AbortError" });
    await clock.tickAsync(0);
    controller.abort();
    await rejected;
    assert.equal(transport.callCount, 1);
    assert.equal(clock.countTimers(), 0);
  });

  it("never retries early for a valid Retry-After that overflows a numeric delay", async () => {
    const response = unavailable("9".repeat(400));
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().resolves(response);
    assert.equal(await fixture(transport).httpOptions.fetch!("https://example.test", {}), response);
    assert.equal(transport.callCount, 1);
  });

  for (const reason of [new DOMException("Cancelled", "AbortError"), new DOMException("Run deadline", "TimeoutError")]) {
    it(`aborts real backoff immediately for ${reason.name} without another fetch`, async () => {
      const clock = sinon.useFakeTimers();
      const cancellation = new AbortController();
      const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().callsFake(async () => unavailable());
      const options = googleRequestRetryOptions({ fetch: transport, random: () => 0 });
      const request = options.fetch!("https://example.test", { signal: cancellation.signal });
      const rejected = assert.rejects(request, reason);
      await clock.tickAsync(0);
      cancellation.abort(reason);
      await rejected;
      assert.equal(transport.callCount, 1);
      assert.equal(clock.countTimers(), 0);
    });
  }

  it("makes no fetch for pre-cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>();
    await assert.rejects(fixture(transport).httpOptions.fetch!("https://example.test", { signal: controller.signal }));
    sinon.assert.notCalled(transport);
  });

  it("clones Request bodies before every attempt", async () => {
    const bodies: string[] = [];
    const transport: typeof fetch = async input => {
      bodies.push(await (input as Request).text());
      return bodies.length === 1 ? unavailable() : success(false);
    };
    const request = new Request("https://example.test", { method: "POST", body: "exact JSON" });
    await fixture(transport).httpOptions.fetch!(request);
    assert.deepEqual(bodies, ["exact JSON", "exact JSON"]);
    assert.equal(request.bodyUsed, false);
  });

  it("does not retry arbitrary streaming init bodies", async () => {
    const transport = sinon.stub<Parameters<typeof fetch>, ReturnType<typeof fetch>>().resolves(unavailable());
    await fixture(transport).httpOptions.fetch!("https://example.test", { body: new ReadableStream() });
    assert.equal(transport.callCount, 1);
  });
});

function fixture(transport: typeof fetch) {
  let now = Date.parse("2026-10-21T00:00:00Z");
  const delays: number[] = [];
  const httpOptions = googleRequestRetryOptions({ fetch: transport, now: () => now, random: () => 0.5,
    delay: async milliseconds => { delays.push(milliseconds); now += milliseconds; } });
  return { httpOptions, delays };
}

function unavailable(retryAfter?: string): Response {
  return new Response(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "Service unavailable" } }),
    { status: 503, headers: retryAfter ? { "Retry-After": retryAfter } : undefined });
}

function success(streaming: boolean): Response {
  return new Response(streaming ? sse("done") : JSON.stringify({ candidates: [{ content: { parts: [{ text: "done" }] } }] }));
}

function sse(text: string): string {
  return `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] })}\n\n`;
}
