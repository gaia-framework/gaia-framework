import "reflect-metadata";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import sinon from "sinon";
import sharp from "sharp";
import { Files, FileState, GoogleGenAI, MediaProcessing, type Content, type Part } from "@google/genai";
import { ConfigService } from "@gaia-framework/config";
import { ToolProcessor } from "../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js";
import type { LoggerService } from "../../../src/core/domain/ports/services/LoggerService.js";
import { GoogleAIService } from "../../../src/core/infrastructure/ai/llm/providers/google/GoogleAIService.js";
import { streamGoogleBufferedToolLoop, streamGoogleNativeToolLoop } from "../../../src/core/infrastructure/ai/llm/providers/google/tools/GoogleToolLoop.js";
import { DefaultToolExecutor } from "../../../src/core/infrastructure/ai/tools/executors/DefaultToolExecutor.js";
import { googleModelProfiles } from "../../../src/core/infrastructure/ai/llm/providers/google/GoogleConfig.js";
import { GoogleAIImageGenerationProvider } from "../../../src/core/infrastructure/ai/images/google/GoogleAIImageGenerationProvider.js";
import { SubagentStateError } from '../../../src/core/domain/models/subagents/Subagent.js';
import { classifyAIExecutionFailure } from '../../../src/core/domain/errors/AIExecutionFailure.js';

interface ProviderRequest {
  contents: Content[];
  generateContentRequest?: { contents: Content[] };
  continuationToken?: string;
  generationConfig: { maxOutputTokens: number; thinkingConfig?: { thinkingLevel?: string } };
}

const prompt: Content[] = [
  { role: "user", parts: [{ text: "Synthetic continuation test." }] },
];

describe("Google GenerateContent installed-SDK transport", function() {
  this.timeout(10_000);

  let server: Server;
  let service: GoogleAIService;
  let client: GoogleGenAI;
  let sandbox: sinon.SinonSandbox;
  let requests: ProviderRequest[];
  let transportReservations: number;
  let reply: (index: number) => { status: number; body: unknown };

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    requests = [];
    transportReservations = 0;
    reply = () => ({ status: 200, body: completed("fixture") });
    // Observe both the SDK default and request-scoped retry transports.
    const transport = globalThis.fetch;

    sandbox.stub(globalThis, "fetch").callsFake((input, init) => {
      transportReservations += 1;

      return transport(input, init);
    });

    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];

      for await (const chunk of request)
        chunks.push(Buffer.from(chunk));

      const body = JSON.parse(
        Buffer.concat(chunks).toString("utf8"),
      ) as ProviderRequest;

      requests.push(body);
      const result = reply(requests.length - 1);

      response.writeHead(result.status, {
        "Content-Type": request.url?.includes("streamGenerateContent")
          ? "text/event-stream"
          : "application/json",
      });
      const json = JSON.stringify(result.body);

      response.end(
        request.url?.includes("streamGenerateContent")
          ? `data: ${json}\n\n`
          : json,
      );
    });

    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address() as AddressInfo;
    const config = sandbox.createStubInstance(ConfigService);

    config.getOptionalString.withArgs("ai.llm.providers.google.apiKey").returns("fixture-unused");
    const tools = sandbox.createStubInstance(ToolProcessor);

    tools.getSchemasForTools.returns([]);
    service = new GoogleAIService(logger(), tools, config);
    client = new GoogleGenAI({
      apiKey: "fixture-unused",
      httpOptions: {
        baseUrl: `http://127.0.0.1:${address.port}`,
        apiVersion: "v1beta",
      },
    });

    Reflect.set(service, "client", client);
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    sandbox.restore();
  });

  for (const profile of googleModelProfiles.filter(
    (profile) => profile.generationPolicy !== "gemini4",
  )) {
    it(`does not enable SDK continuation for ${profile.info.providerModel}`, async () => {
      reply = () => ({
        status: 200,
        body: continuation("Legacy partial response"),
      });

      await service.getModelResponse(prompt, profile.info.id);

      assert.equal(
        requests.length,
        1,
        "Legacy models must not acquire extra SDK generation requests",
      );
      assert.deepEqual(requests[0].contents, prompt);
      assert.equal(transportReservations, 1);
    });
  }

  it("keeps video processing model-specific when the SDK reuses an uploaded clip", async () => {
    const file = {
      name: "files/fixture",
      uri: "https://example.test/files/fixture",
      state: FileState.ACTIVE,
      expirationTime: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const upload = sandbox.stub(Files.prototype, "upload").resolves(file);
    sandbox.stub(Files.prototype, "get").resolves(file);

    const clip: Content[] = [{
      role: "user",
      parts: [{ inlineData: { mimeType: "video/mp4", displayName: "fixture", data: "AQID" } }],
    }];
    const fileData = { mimeType: "video/mp4", fileUri: file.uri };

    await service.getModelResponse(clip, "google/gemini-4-hydrogen");
    await service.getModelResponse(clip, "google/gemini-helium");
    await service.getModelResponse(clip, "google/gemini-3.7-flash");

    sinon.assert.calledOnce(upload);
    assert.deepEqual(requests.map(request => request.contents[0].parts?.[0]), [
      { fileData, mediaProcessing: MediaProcessing.AGENTIC },
      { fileData },
      { fileData, mediaProcessing: MediaProcessing.STATIC },
    ]);
  });

  it("serializes Hydrogen's supported XHIGH value through the installed SDK", async () => {
    await service.getModelResponse(prompt, "google/gemini-4-hydrogen", {
      settings: { reasoningEffort: "xhigh" },
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].generationConfig.thinkingConfig?.thinkingLevel, "XHIGH");
  });

  it("retains single-request legacy streaming despite SDK continuation metadata", async () => {
    reply = () => ({ status: 200, body: continuation("Legacy stream") });
    const stream = await service.getModelResponseStream(
      prompt,
      "google/gemini-3.8-flash",
    );
    let text = "";

    for await (const chunk of stream)
      text += chunk.text ?? "";

    assert.equal(text, "Legacy stream");
    assert.equal(requests.length, 1);
  });

  it("accounts for each rejected legacy request without enabling continuation", async () => {
    reply = (index) => index === 0
      ? { status: 503, body: { error: { code: 503, message: "Synthetic unavailable response" } } }
      : { status: 200, body: completed("Recovered") };

    const response = await service.getModelResponse(prompt, "google/gemini-3.8-flash");

    assert.equal(response.text, "Recovered");
    assert.equal(requests.length, 2);
    assert.equal(transportReservations, 2);
    assert.deepEqual(requests[1], requests[0]);
    assert.equal(requests[1].continuationToken, undefined);
  });

  it("accounts for each rejected token-count request and preserves its contents", async () => {
    reply = (index) => index === 0
      ? { status: 503, body: { error: { code: 503, message: "Synthetic unavailable response" } } }
      : { status: 200, body: { totalTokens: 17 } };

    assert.equal(await service.countTokens(prompt, "google/gemini-3.8-flash"), 17);
    assert.equal(requests.length, 2);
    assert.equal(transportReservations, 2);
    assert.deepEqual(requests[1], requests[0]);
    assert.deepEqual(requests[0].generateContentRequest?.contents, prompt);
  });

  for (const model of [
    "google/nano-banana-2-lite",
    "google/nano-banana-2",
    "google/nano-banana-2.1",
    "google/nano-banana-pro",
  ]) {
    it(`keeps ${model} image generation single-request after the SDK upgrade`, async () => {
      const png = await sharp({
        create: { width: 1, height: 1, channels: 3, background: "blue" },
      })
        .png()
        .toBuffer();
      const body = continuation("");

      body.candidates[0].content.parts = [
        { inlineData: { mimeType: "image/png", data: png.toString("base64") } },
      ];
      reply = () => ({ status: 200, body });
      const config = sandbox.createStubInstance(ConfigService);

      config.getString.returns("fixture-unused");
      const provider = new GoogleAIImageGenerationProvider(config);

      Reflect.set(provider, "ai", client);

      const images = await provider.generateImages({
        model,
        prompt: "Synthetic single-request image",
      });

      assert.equal(requests.length, 1);
      assert.deepEqual(images, [
        `data:image/png;base64,${png.toString("base64")}`,
      ]);
    });
  }

  for (const model of ["google/gemini-4-carbon", "google/gemini-4-hydrogen", "google/gemini-4-neon", "google/gemini-helium"]) {
    it(`${model} combines continuation hops into one canonical completed model turn`, async () => {
      reply = (index) => ({
        status: 200,
        body: index === 0 ? continuation("First ") : completed("second."),
      });
      const updates = [];

      for await (const update of streamGoogleBufferedToolLoop({
        contents: prompt,
        maxIterations: 2,
        toolExecutionContext: { userId: "fixture-owner" },
        toolExecutor: sandbox.createStubInstance(DefaultToolExecutor),
        loggerService: logger(),
        request: (contents) =>
          service.getModelResponse(contents, model, {
            settings: { maxTokens: 65_536 },
          }),
      })) {
        updates.push(update);
      }

      assert.equal(requests.length, 2);
      assert.equal(
        transportReservations,
        2,
        "Request-scoped accounting must include every continuation hop",
      );
      assert.deepEqual(requests[0].contents, prompt);
      assert.deepEqual(
        requests[1].contents,
        prompt,
        "Continuation must not append a partial assistant turn",
      );
      assert.equal(requests[1].continuationToken, "fixture-checkpoint");
      assert(
        requests.every(
          (request) => request.generationConfig.maxOutputTokens === 65_536,
        ),
      );
      const terminals = updates.filter((update) => update.kind === "completed");

      assert.equal(terminals.length, 1);
      assert.equal(
        terminals[0].content.parts?.map((part) => part.text ?? "").join(""),
        "First second.",
      );
    });

    it(`${model} streams continuation text once and preserves the capped request`, async () => {
      reply = (index) => ({
        status: 200,
        body: index === 0 ? continuation("First ") : completed("second."),
      });
      const stream = await service.getModelResponseStream(
        prompt,
        model,
        {
          settings: { maxTokens: 65_536 },
        },
      );
      let text = "";

      for await (const chunk of stream)
        text += chunk.text ?? "";

      assert.equal(text, "First second.");
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1].contents, prompt);
      assert.equal(requests[1].continuationToken, "fixture-checkpoint");
    });
  }

  for (const streamed of [false, true]) {
    it(`reserves every installed-SDK Carbon continuation before ${streamed ? 'streaming' : 'buffered'} dispatch`, async () => {
      reply = index => ({ status: 200, body: index === 0 ? continuation('First ') : completed('second.') });
      const settleExtra = sandbox.stub().resolves();
      const settleInitial = sandbox.stub().resolves();
      const reserveExtra = sandbox.stub().callsFake(async (maxTokens: number) => {
        assert.equal(requests.length, 1, 'The next physical request must not reach the server before reservation.');
        assert.equal(maxTokens, 65_536);

        return settleExtra;
      });
      const options = {
        settings: { maxTokens: 65_536 },
        disableRetries: true,
        reserveAdditionalModelRequest: reserveExtra,
        onPhysicalModelUsage: settleInitial
      };
      let text = '';

      if (streamed) {
        for await (const chunk of await service.getModelResponseStream(prompt, 'google/gemini-4-carbon', options))
          text += chunk.text ?? '';
      } else {
        text = (await service.getModelResponse(prompt, 'google/gemini-4-carbon', options)).text ?? '';
      }

      assert.equal(text, 'First second.');
      assert.equal(requests.length, 2);
      sinon.assert.calledOnce(reserveExtra);
      sinon.assert.calledOnceWithExactly(settleInitial, { inputTokens: 3, outputTokens: 2, cachedInputTokens: undefined, reasoningOutputTokens: undefined });
      sinon.assert.calledOnceWithExactly(settleExtra, { inputTokens: 3, outputTokens: 2, cachedInputTokens: undefined, reasoningOutputTokens: undefined });
      sinon.assert.callOrder(settleInitial, reserveExtra, settleExtra);
    });
  }

  for (const streamed of [false, true]) {
    it(`settles ${streamed ? 'streamed' : 'buffered'} physical receipts once without replaying the SDK aggregate`, async () => {
      reply = index => ({
        status: 200,
        body: {
          ...(index === 0 ? continuation('First ') : completed('second.')),
          usageMetadata: index === 0 ? { promptTokenCount: 3, candidatesTokenCount: 2, thoughtsTokenCount: 1, cachedContentTokenCount: 1 }
            : { promptTokenCount: 5, candidatesTokenCount: 4, thoughtsTokenCount: 2, cachedContentTokenCount: 2 },
        }
      });
      const initial = sandbox.stub().resolves();
      const extra = sandbox.stub().resolves();
      const reserve = sandbox.stub().resolves(extra);
      const options = {
        settings: { maxTokens: 65_536 },
        reserveAdditionalModelRequest: reserve,
        onPhysicalModelUsage: initial
      };
      const common = {
        contents: prompt,
        maxIterations: 2,
        toolExecutionContext: { userId: 'fixture', onModelUsage: initial },
        toolExecutor: sandbox.createStubInstance(DefaultToolExecutor),
        loggerService: logger()
      };
      const updates = streamed ? streamGoogleNativeToolLoop({
        ...common,
        textContentItemId: 'text',
        request: contents => service.getModelResponseStream(contents, 'google/gemini-4-carbon', options)
      })
        : streamGoogleBufferedToolLoop({
          ...common,
          request: contents => service.getModelResponse(contents, 'google/gemini-4-carbon', options)
        });

      for await (const _update of updates) { /* Consume SDK canonical continuation. */ }

      sinon.assert.calledOnceWithExactly(initial, { inputTokens: 3, outputTokens: 3, cachedInputTokens: 1, reasoningOutputTokens: 1 });
      sinon.assert.calledOnceWithExactly(extra, { inputTokens: 5, outputTokens: 6, cachedInputTokens: 2, reasoningOutputTokens: 2 });
      sinon.assert.calledOnce(reserve);
      assert.equal(requests.length, 2);
    });
  }

  it('rejects an exhausted continuation reservation before another installed-SDK request', async () => {
    reply = () => ({ status: 200, body: continuation('First ') });
    const exhausted = new SubagentStateError('budget_exhausted');
    const settleInitial = sandbox.stub().resolves();

    await assert.rejects(service.getModelResponse(prompt, 'google/gemini-4-carbon', {
      settings: { maxTokens: 65_536 },
      disableRetries: true,
      onPhysicalModelUsage: settleInitial,
      reserveAdditionalModelRequest: async () => {
        throw exhausted;
      },
    }), error => classifyAIExecutionFailure(error).code === 'subagent_budget_exhausted');
    assert.equal(requests.length, 1);
    sinon.assert.calledOnceWithExactly(settleInitial, { inputTokens: 3, outputTokens: 2, cachedInputTokens: undefined, reasoningOutputTokens: undefined });
  });

  it('keeps three physical hop receipts bound to three distinct settlements', async () => {
    reply = index => ({ status: 200, body: index < 2 ? continuation(`${index} `) : completed('done') });
    const settlements = [sandbox.stub().resolves(), sandbox.stub().resolves(), sandbox.stub().resolves()];
    const reserve = sandbox.stub();

    reserve.onFirstCall().resolves(settlements[1]);
    reserve.onSecondCall().resolves(settlements[2]);
    await service.getModelResponse(prompt, 'google/gemini-4-carbon', {
      settings: { maxTokens: 65_536 },
      reserveAdditionalModelRequest: reserve,
      onPhysicalModelUsage: settlements[0]
    });
    assert.equal(requests.length, 3);
    sinon.assert.calledTwice(reserve);

    for (const settle of settlements)
      sinon.assert.calledOnce(settle);

    sinon.assert.callOrder(settlements[0], reserve, settlements[1], settlements[2]);
  });

  for (const streamed of [false, true]) {
    it(`stops before another ${streamed ? 'streamed' : 'buffered'} hop when receipt persistence fails`, async () => {
      reply = () => ({ status: 200, body: continuation('First ') });
      const settle = sandbox.stub().rejects(new Error('receipt persistence failed'));
      const reserve = sandbox.stub().resolves(sandbox.stub().resolves());
      const options = {
        settings: { maxTokens: 65_536 },
        reserveAdditionalModelRequest: reserve,
        onPhysicalModelUsage: settle
      };

      await assert.rejects(async () => {
        if (streamed) {
          for await (const _chunk of await service.getModelResponseStream(prompt, 'google/gemini-4-carbon', options)) { /* Consume the failed receipt. */ }
        } else await service.getModelResponse(prompt, 'google/gemini-4-carbon', options);
      });
      assert.equal(requests.length, 1);
      sinon.assert.calledOnce(settle);
      sinon.assert.notCalled(reserve);
    });
  }

  it("does not retry a rejected creation or continue after caller cancellation", async () => {
    reply = () => ({
      status: 429,
      body: { error: { code: 429, message: "Synthetic quota failure" } },
    });

    await assert.rejects(
      service.getModelResponse(prompt, "google/gemini-4-carbon"),
    );
    assert.equal(requests.length, 1);

    assert.equal(
      transportReservations,
      1,
      "Rejected attempts must consume a reservation",
    );

    const controller = new AbortController();

    reply = () => {
      controller.abort();

      return { status: 200, body: continuation("partial") };
    };

    await assert.rejects(
      service.getModelResponse(prompt, "google/gemini-4-carbon", {
        abortSignal: controller.signal,
        settings: { maxTokens: 65_536 },
      }),
    );
    assert.equal(
      requests.length,
      2,
      "Cancellation must prevent a continuation HTTP request",
    );
  });
});

function completed(text: string) {
  return {
    candidates: [
      { content: { role: "model", parts: [{ text }] }, finishReason: "STOP" },
    ],
    usageMetadata: {
      promptTokenCount: 3,
      candidatesTokenCount: 2,
      totalTokenCount: 5,
    },
  };
}

function continuation(text: string) {
  const parts: Part[] = [{ text }];

  return {
    candidates: [
      {
        content: { role: "model", parts },
        finishReason: "CONTINUATION",
        continuationToken: "fixture-checkpoint",
      },
    ],
    usageMetadata: {
      promptTokenCount: 3,
      candidatesTokenCount: 2,
      totalTokenCount: 5,
    },
  };
}

function logger(): LoggerService {
  return { info() {}, warn() {}, error() {}, debug() {} };
}
