import { expect } from "chai";
import sinon from "sinon";
import { rejects } from "node:assert/strict";
import type {
  GenerateContentParameters,
  GenerateContentResponse,
} from "@google/genai";
import { GoogleAIService } from "./GoogleAIService.js";
import { CONTEXT_SUMMARY_JSON_SCHEMA } from "../../context/PortableContextAdapter.js";
import type { ToolReference } from "../../../../../domain/models/tools/ToolReference.js";
import { buildGoogleTokenCountRequest } from "./GoogleTokenCountRequest.js";

describe("GoogleAIService", () => {
  const outputSchema = { name: 'private_review', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } };

  it('omits unsupported Nano Banana 3 sampling and token controls and enforces its reservation', async () => {
    const generate = sinon.stub().resolves({ candidates: [] });
    const service = createService(generate);
    const model = 'google/gemini-nano-banana-3';
    const toolExecutionContext = { userId: 'owner', subagentBudget: true as const };
    await rejects(service.getModelResponse([], model, { toolExecutionContext }));
    await rejects(service.getModelResponse([], model, { settings: { maxTokens: 1024 }, toolExecutionContext }));
    sinon.assert.notCalled(generate);
    await service.getModelResponse([], model, { settings: { maxTokens: 65536, temperature: 0.7, topP: 0.9 }, toolExecutionContext });
    const config = generate.firstCall.args[0].config;
    expect(config.maxOutputTokens).to.equal(undefined);
    expect(config.temperature).to.equal(undefined);
    expect(config.topP).to.equal(undefined);
  });

  it('uses the same default output budget as the context adapter for direct calls', async () => {
    const generate = sinon.stub().resolves({ candidates: [] });
    const service = createService(generate);

    await service.getModelResponse([], 'google/gemini-3.8-flash', { tools: [] });
    await service.getModelResponse([], 'google/gemini-3.1-flash-image', { tools: [] });

    expect(generate.firstCall.args[0].config.maxOutputTokens).to.equal(65_536);
    expect(generate.secondCall.args[0].config.maxOutputTokens).to.equal(8_192);
  });

  for (const streaming of [false, true]) {
    it(`keeps the delegated Gemini 4 ceiling on ${streaming ? 'streaming' : 'buffered'} calls without settings`, async () => {
      const generate = sinon.stub().resolves(streaming ? emptyResponseStream() : { candidates: [] });
      const service = createService(generate, sinon.stub(), generate);
      const options = { toolExecutionContext: { userId: 'owner', subagentBudget: true as const }, tools: [] };

      if (streaming) await service.getModelResponseStream([], 'google/gemini-4-carbon', options);
      else await service.getModelResponse([], 'google/gemini-4-carbon', options);

      expect(generate.firstCall.args[0].config).to.include({ maxOutputTokens: 8_192, automaticContinuation: true });
    });

    it(`maps an explicit schema without tools in ${streaming ? 'streaming' : 'buffered'} requests`, async () => {
      const generate = sinon.stub().resolves(streaming ? emptyResponseStream() : { candidates: [] });
      const service = createService(streaming ? sinon.stub() : generate, sinon.stub(), streaming ? generate : sinon.stub());
      const controller = new AbortController();
      const options = { outputSchema, tools: [], abortSignal: controller.signal, settings: { maxTokens: 1024 } };

      if (streaming) await service.getModelResponseStream([], 'google/gemini-3.1-flash-lite', options);
      else await service.getModelResponse([], 'google/gemini-3.1-flash-lite', options);

      const request = generate.firstCall.args[0] as GenerateContentParameters;

      expect(request.config?.responseJsonSchema).to.deep.equal(outputSchema.schema);
      expect(request.config?.responseMimeType).to.equal('application/json');
      expect(request.config?.maxOutputTokens).to.equal(1024);
      expect(request.config?.abortSignal).to.equal(controller.signal);
      expect(request.config?.tools).to.be.undefined;
    });
  }

  for (const model of ['google/gemini-3.7-flash', 'google/gemini-3.1-flash-image']) {
    it(`rejects unsupported schema model ${model} before dispatch`, async () => {
      const generate = sinon.stub();

      await rejects(createService(generate).getModelResponse([], model, { outputSchema, tools: [] }));

      sinon.assert.notCalled(generate);
    });
  }

  it('rejects schema requests with actual tools instead of silently dropping either contract', async () => {
    const generate = sinon.stub();

    await rejects(createService(generate).getModelResponse([], 'google/gemini-3.1-flash-lite', { outputSchema }));

    sinon.assert.notCalled(generate);
  });

  it('keeps a budgeted physical request out of the automatic HTTP retry wrapper', async () => {
    const generateContent = sinon.stub().resolves({ candidates: [] });

    await createService(generateContent).getModelResponse([], 'google/gemini-3.5-flash', { disableRetries: true, settings: { maxTokens: 1200 } });

    expect(generateContent.firstCall.args[0].config.httpOptions).to.deep.equal({ retryOptions: { attempts: 1 } });
  });

  for (const streaming of [false, true]) {
    it(`disables hidden 503 retries on delegated ${streaming ? 'streaming' : 'buffered'} generation`, async () => {
      const generate = sinon.stub().resolves(streaming ? (async function*() { })() : { candidates: [] });
      const service = createService(generate);

      if (streaming) (service as unknown as { client: object }).client = { models: { generateContentStream: generate } };

      const options = {
        toolExecutionContext: { userId: 'owner', subagentBudget: true as const },
        settings: { maxTokens: 1000 }
      };

      if (streaming) await service.getModelResponseStream([], 'google/gemini-3.5-flash', options);
      else await service.getModelResponse([], 'google/gemini-3.5-flash', options);

      expect(generate.firstCall.args[0].config.httpOptions).to.deep.equal({ retryOptions: { attempts: 1 } });
    });
  }

  it("passes an explicitly requested response schema with JSON MIME and the same output ceiling", async () => {
    const generateContent = sinon.stub().resolves({ candidates: [] });

    await createService(generateContent).getModelResponse(
      [],
      "google/gemini-3.5-flash",
      {
        tools: [],
        settings: { maxTokens: 822 },
        responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA,
      },
    );

    const config = generateContent.firstCall.args[0].config;

    expect(config.responseMimeType).to.equal("application/json");
    expect(config.responseJsonSchema).to.equal(CONTEXT_SUMMARY_JSON_SCHEMA);
    expect(config.maxOutputTokens).to.equal(822);
    expect(config.thinkingConfig).to.deep.equal({ includeThoughts: true });
    expect(config.tools).to.be.undefined;
    expect(config.httpOptions.retryOptions).to.deep.equal({ attempts: 1 });
    expect(config.httpOptions.fetch).to.be.a("function");
  });

  it("keeps ordinary JSON generation free of the context summary schema", async () => {
    const generateContent = sinon.stub().resolves({ candidates: [] });

    await createService(generateContent).getModelResponse(
      [],
      "google/gemini-3.5-flash",
      { outputFormat: "json_object", settings: { maxTokens: 1200, reasoningEffort: "high" } },
    );

    const config = generateContent.firstCall.args[0].config;

    expect(config.responseMimeType).to.equal("application/json");
    expect(config).not.to.have.property("responseJsonSchema");
    expect(config.maxOutputTokens).to.equal(1200);
    expect(config.thinkingConfig).to.deep.equal({ includeThoughts: true, thinkingLevel: "HIGH" });
  });

  for (const model of ["gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon", "gemini-helium"] as const) {
    describe(`${model} generation policy`, () => {
      const efforts = model === "gemini-helium"
        ? [undefined, "minimal", "low", "medium", "high", "xhigh"] as const
        : [undefined, "low", "medium", "high"] as const;

      for (const effort of efforts) {
        it(`uses ${effort ?? "provider default"} thinking without legacy sampling or penalties`, async () => {
          const generateContent = sinon.stub().resolves({ candidates: [] });
          const service = createService(generateContent);

          await service.getModelResponse(
            [{ role: "user", parts: [{ text: "hello" }] }],
            `google/${model}`,
            {
              instructions: "Be concise.",
              outputFormat: "json_object",
              settings: {
                reasoningEffort: effort,
                temperature: 0.3,
                topP: 0.7,
                frequencyPenalty: 0.5,
                presencePenalty: 0.5,
              },
            },
          );

          const request = generateContent.firstCall
            .args[0] as GenerateContentParameters;

          expect(request.model).to.equal(model);
          expect(request.config).to.include({
            maxOutputTokens: 65_536,
            systemInstruction: "Be concise.",
            responseMimeType: "application/json",
            automaticContinuation: true,
          });
          expect(request.config).not.to.have.any.keys(
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
          );
          expect(request.config?.thinkingConfig).to.deep.equal({
            includeThoughts: true,
            ...(effort ? { thinkingLevel: effort.toUpperCase() } : {}),
          });
          expect(request.config?.httpOptions).to.deep.equal({
            timeout: 1_200_000,
            retryOptions: { attempts: 1 },
          });
        });
      }

      const unsupported = model === "gemini-helium" ? ["none", "max"] as const : ["none", "minimal", "max"] as const;

      for (const reasoningEffort of unsupported) {
        it(`rejects ${reasoningEffort} before a request`, async () => {
          const generateContent = sinon.stub();

          await rejects(
            createService(generateContent).getModelResponse(
              [],
              `google/${model}`,
              {
                settings: { reasoningEffort },
              },
            ),
            { code: "provider_request_rejected" },
          );

          sinon.assert.notCalled(generateContent);
        });
      }

      for (const maxTokens of [
        0,
        -1,
        1.5,
        65_537,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        it(`rejects the invalid output ceiling ${maxTokens} without generation`, async () => {
          const generateContent = sinon.stub();

          await rejects(
            createService(generateContent).getModelResponse(
              [],
              `google/${model}`,
              {
                settings: { maxTokens },
              },
            ),
            { code: "provider_request_rejected" },
          );

          sinon.assert.notCalled(generateContent);
        });
      }

      it("preserves tools and an explicit capped output request", async () => {
        const generateContent = sinon.stub().resolves({ candidates: [] });

        await createService(generateContent).getModelResponse(
          [],
          model,
          {
            tools: [{ name: "lookup_weather" }],
            settings: { maxTokens: 65_536 },
          },
        );

        const request = generateContent.firstCall
          .args[0] as GenerateContentParameters;

        expect(request.config?.maxOutputTokens).to.equal(65_536);
        expect(request.config?.tools).to.have.lengthOf(1);
      });

      it("bounds streaming with the same policy and caller cancellation", async () => {
        const generateContentStream = sinon
          .stub()
          .resolves(emptyResponseStream());
        const controller = new AbortController();
        const service = createService(
          sinon.stub(),
          sinon.stub(),
          generateContentStream,
        );

        await service.getModelResponseStream([], `google/${model}`, {
          abortSignal: controller.signal,
          settings: { maxTokens: 65_536, reasoningEffort: "low" },
        });
        controller.abort();

        const request = generateContentStream.firstCall
          .args[0] as GenerateContentParameters;

        expect(request.config?.maxOutputTokens).to.equal(65_536);
        expect(request.config?.abortSignal?.aborted).to.equal(true);
        expect(request.config?.abortSignal?.reason).to.equal(
          controller.signal.reason,
        );
      });

      it("propagates its overall deadline and never contacts the provider after pre-cancellation", async () => {
        const deadline = new AbortController();
        const timeout = sinon
          .stub(AbortSignal, "timeout")
          .returns(deadline.signal);
        const generateContent = sinon.stub().resolves({ candidates: [] });

        try {
          const service = createService(generateContent);

          await service.getModelResponse([], `google/${model}`);

          const request = generateContent.firstCall
            .args[0] as GenerateContentParameters;

          deadline.abort(new DOMException("Generation deadline", "TimeoutError"));

          expect(request.config?.abortSignal?.aborted).to.equal(true);
          sinon.assert.calledWithExactly(timeout, 1_200_000);

          generateContent.resetHistory();
          await rejects(service.getModelResponse([], `google/${model}`));

          sinon.assert.notCalled(generateContent);
        } finally {
          timeout.restore();
        }
      });
    });
  }

  for (const streaming of [false, true]) {
    it(`maps Hydrogen xhigh thinking in ${streaming ? "streamed" : "completed"} generation`, async () => {
      const generate = sinon.stub().resolves(streaming ? emptyResponseStream() : { candidates: [] });
      const service = createService(streaming ? sinon.stub() : generate, sinon.stub(), streaming ? generate : sinon.stub());
      const options = { settings: { reasoningEffort: "xhigh" as const } };

      if (streaming) {
        await service.getModelResponseStream([], "google/gemini-4-hydrogen", options);
      } else {
        await service.getModelResponse([], "google/gemini-4-hydrogen", options);
      }

      expect(generate.firstCall.args[0].config.thinkingConfig).to.deep.equal({
        includeThoughts: true,
        thinkingLevel: "XHIGH",
      });
    });
  }

  for (const model of ["gemini-4-carbon", "gemini-3.8-flash", "gemini-nano-banana-2.1"]) {
    it(`rejects xhigh for ${model} before contacting Google`, async () => {
      const generate = sinon.stub();

      await rejects(createService(generate).getModelResponse([], model, {
        settings: { reasoningEffort: "xhigh" },
      }), { code: "provider_request_rejected" });

      sinon.assert.notCalled(generate);
    });
  }

  for (const effort of [undefined, "minimal", "medium", "high"] as const) {
    it(`builds native Nano Banana 2.1 requests with ${effort ?? "provider default"} thinking`, async () => {
      const generateContent = sinon.stub().resolves({ candidates: [] });
      const service = createService(generateContent);
      const cancellation = new AbortController();

      await service.getModelResponse([], "google/gemini-nano-banana-2.1", {
        settings: { reasoningEffort: effort, temperature: 0.7, topP: 0.8 },
        abortSignal: cancellation.signal,
      });

      const request = generateContent.firstCall.args[0];

      expect(request.model).to.equal("gemini-nano-banana-2.1");
      expect(request.config).to.include({ temperature: 0.7, topP: 0.8 });
      expect(request.config.responseModalities).to.deep.equal([
        "TEXT",
        "IMAGE",
      ]);
      expect(request.config.abortSignal).to.equal(cancellation.signal);
      expect(request.config.tools).to.be.undefined;
      expect(request.config.thinkingConfig).to.deep.equal({
        includeThoughts: true,
        ...(effort ? { thinkingLevel: effort.toUpperCase() } : {}),
      });
    });
  }

  for (const reasoningEffort of ["low", "xhigh", "max"] as const) {
    it(`rejects unsupported Nano Banana 2.1 thinking ${reasoningEffort} before generation`, async () => {
      const generateContent = sinon.stub();
      const service = createService(generateContent);

      await rejects(
        service.getModelResponse([], "google/gemini-nano-banana-2.1", {
          settings: { reasoningEffort },
        }),
        { code: "provider_request_rejected" },
      );

      sinon.assert.notCalled(generateContent);
    });
  }

  it("rejects direct native streaming and function tools for Nano Banana 2.1", async () => {
    const generateContent = sinon.stub();
    const service = createService(generateContent);

    await rejects(
      service.getModelResponseStream([], "google/gemini-nano-banana-2.1"),
      {
        message: "The selected Google model does not support native streaming.",
      },
    );
    await rejects(
      service.getModelResponse([], "google/gemini-nano-banana-2.1", {
        tools: [{ name: "edit_image" }],
      }),
    );

    sinon.assert.notCalled(generateContent);
  });

  for (const effort of [undefined, "none", "low", "medium", "high"] as const) {
    it(`builds Flash 3.8 requests with ${effort ?? "default"} reasoning and no sampling parameters`, async () => {
      const generateContent = sinon.stub().resolves({ candidates: [] });
      const service = createService(generateContent);

      await service.getModelResponse(
        [{ role: "user", parts: [{ text: "hello" }] }],
        "google/gemini-3.8-flash",
        {
          settings: {
            temperature: 0.7,
            topP: 0.8,
            maxTokens: 1024,
            reasoningEffort: effort,
          },
        },
      );

      const request = generateContent.firstCall.args[0];

      expect(request.model).to.equal("gemini-3.8-flash");
      expect(request.config).not.to.have.property("temperature");
      expect(request.config).not.to.have.property("topP");
      expect(request.config.maxOutputTokens).to.equal(1024);
      expect(request.config.automaticContinuation).to.equal(false);
      expect(request.config.thinkingConfig).to.deep.equal({
        includeThoughts: effort !== "none",
        ...(effort && effort !== "none"
          ? { thinkingLevel: effort.toUpperCase() }
          : {}),
      });
    });
  }

  for (const reasoningEffort of ["minimal", "xhigh", "max"] as const) {
    it(`rejects ${reasoningEffort} reasoning before calling Flash 3.8`, async () => {
      const generateContent = sinon.stub();
      const service = createService(generateContent);
      let failure: unknown;

      try {
        await service.getModelResponse(
          [{ role: "user", parts: [{ text: "hello" }] }],
          "google/gemini-3.8-flash",
          {
            // Valid shared settings must still satisfy this model's capabilities.
            settings: { reasoningEffort },
          },
        );
      } catch (error) {
        failure = error;
      }

      expect(failure).to.have.property("code", "provider_request_rejected");
      sinon.assert.notCalled(generateContent);
    });
  }

  it("retains sampling parameters for older models", async () => {
    const generateContent = sinon.stub().resolves({ candidates: [] });

    await createService(generateContent).getModelResponse(
      [],
      "google/gemini-3.7-flash",
      {
        settings: { temperature: 0.7, topP: 0.8 },
      },
    );

    expect(generateContent.firstCall.args[0].config).to.include({
      temperature: 0.7,
      topP: 0.8,
    });
  });

  it("normalizes SDK access failures at the generation boundary", async () => {
    const generateContent = sinon
      .stub()
      .rejects(Object.assign(new Error("secret"), { status: 403 }));
    let failure: unknown;

    try {
      await createService(generateContent).getModelResponse(
        [],
        "google/gemini-3.8-flash",
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).to.have.property("code", "provider_access_denied");
    expect(JSON.stringify(failure)).not.to.contain("secret");
  });

  it("builds a typed Gemini request without silently enabling built-in tools", async () => {
    const generateContent = sinon.stub().resolves({ candidates: [] });
    const service = createService(generateContent);

    await service.getModelResponse(
      [{ role: "user", parts: [{ text: "hello" }] }],
      "google/gemini-3.7-flash",
      {
        tools: [{ name: "lookup_weather" }],
        instructions: "Be concise",
        settings: { reasoningEffort: "low", maxTokens: 1200 },
      },
    );

    const request = generateContent.firstCall.args[0];

    expect(request.model).to.equal("gemini-3.7-flash");
    expect(request.config).to.deep.include({
      systemInstruction: "Be concise",
      maxOutputTokens: 1200,
      thinkingConfig: { includeThoughts: true, thinkingLevel: "LOW" },
    });
    expect(request.config.tools).to.deep.equal([
      {
        functionDeclarations: [
          {
            name: "lookup_weather",
            description: "Weather lookup",
            parametersJsonSchema: { type: "object", properties: {} },
          },
        ],
      },
    ]);
    expect(request.config).not.to.have.property("googleTools");
    expect(request.config.temperature).to.be.undefined;
    expect(request.config).not.to.have.property("responseJsonSchema");
  });

  it("uses the typed SDK token-count operation without a key-bearing URL", async () => {
    const countTokens = sinon.stub().resolves({ totalTokens: 42 });
    const service = createService(sinon.stub(), countTokens);

    const result = await service.countTokens(
      [{ role: "user", parts: [{ text: "hello" }] }],
      "google/gemini-3.5-flash",
    );

    expect(result).to.equal(42);

    const request = countTokens.firstCall.args[0];
    const expected = buildGoogleTokenCountRequest(
      "gemini-3.5-flash", [{ role: "user", parts: [{ text: "hello" }] }],
    );

    expect(request.config.httpOptions.retryOptions).to.deep.equal({ attempts: 1 });
    expect(request.config.httpOptions.fetch).to.be.a("function");
    expect(request).to.deep.equal({
      ...expected,
      config: {
        ...expected.config,
        httpOptions: {
          ...expected.config?.httpOptions,
          retryOptions: { attempts: 1 },
          fetch: request.config.httpOptions.fetch,
        }
      }
    });
  });

  it("counts the full generation envelope without unsupported Developer API config fields", async () => {
    const countTokens = sinon.stub().resolves({ totalTokens: 123 });
    const service = createService(sinon.stub(), countTokens);
    const controller = new AbortController();
    const contents = [{ role: 'user', parts: [{ text: 'History' }] }];

    expect(await service.countTokens(contents, 'google/gemini-3.5-flash', controller.signal, {
      instructions: 'Preserve task identities.',
      tools: [{ name: 'lookup_weather' }],
      responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA,
    })).to.equal(123);

    const request = countTokens.firstCall.args[0];

    expect(request.config.abortSignal).to.equal(controller.signal);
    expect(request.config).not.to.have.any.keys('systemInstruction', 'tools', 'generationConfig');
    expect(request.config.httpOptions.extraBody.generateContentRequest).to.deep.equal({
      model: 'models/gemini-3.5-flash',
      contents,
      systemInstruction: { role: 'user', parts: [{ text: 'Preserve task identities.' }] },
      tools: [{
        functionDeclarations: [{
          name: 'lookup_weather',
          description: 'Weather lookup',
          parametersJsonSchema: { type: 'object', properties: {} },
        }]
      }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: CONTEXT_SUMMARY_JSON_SCHEMA },
    });
  });

  it("disables provider thinking when reasoning effort is none", async () => {
    const generateContent = sinon.stub().resolves({ candidates: [] });
    const service = createService(generateContent);

    await service.getModelResponse(
      [{ role: "user", parts: [{ text: "hello" }] }],
      "google/gemini-3.7-flash",
      { settings: { reasoningEffort: "none" } },
    );

    expect(
      generateContent.firstCall.args[0].config.thinkingConfig,
    ).to.deep.equal({
      includeThoughts: false,
    });
  });

  it("rejects tool declarations for conversational image models", async () => {
    const service = createService(sinon.stub());
    let failure: unknown;

    try {
      await service.getModelResponse(
        [{ role: "user", parts: [{ text: "draw" }] }],
        "google/gemini-3.1-flash-image",
        { tools: [{ name: "lookup_weather" }] },
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
  });
});

function createService(
  generateContent: sinon.SinonStub,
  countTokens: sinon.SinonStub = sinon.stub(),
  generateContentStream: sinon.SinonStub = sinon.stub(),
): GoogleAIService {
  const service = new GoogleAIService(
    { error: sinon.stub() } as never,
    {
      getSchemasForTools: sinon.stub().callsFake((tools?: readonly ToolReference[] | null) => tools?.length === 0 ? [] : [
        {
          name: "lookup_weather",
          description: "Weather lookup",
          parameters: { type: "object", properties: {} },
        },
      ]),
    } as never,
    { getOptionalString: sinon.stub().returns("test-key") } as never,
  );

  (
    service as unknown as {
      client: {
        models: {
          generateContent: sinon.SinonStub;
          countTokens: sinon.SinonStub;
          generateContentStream: sinon.SinonStub;
        };
      };
    }
  ).client = {
    models: { generateContent, countTokens, generateContentStream },
  };

  return service;
}

async function* emptyResponseStream(): AsyncGenerator<GenerateContentResponse> {
  // The policy tests inspect the request, not a synthetic provider result.
}
