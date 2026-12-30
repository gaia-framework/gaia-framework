import { expect } from "chai";
import sinon from "sinon";
import { RealtimeMediaVisionRunnerError } from "../../application/ports/RealtimeMediaVisionRunner.js";
import { CoreRealtimeMediaVisionRunner } from "./CoreRealtimeMediaVisionRunner.js";
import { openaiModelInfo } from "../../../../core/infrastructure/ai/llm/providers/openai/OpenAIConfig.js";

describe("CoreRealtimeMediaVisionRunner", () => {
  it("accepts Astra from the real catalog and keeps the image analysis run tool-free", async () => {
    const createConversation = sinon.stub().resolves({ id: "conversation-1" });
    const createRun = sinon.stub().resolves({ runId: "run-1" });
    const runner = new CoreRealtimeMediaVisionRunner(
      () => ({ createConversation, getConversation: sinon.stub().resolves(null) }) as never,
      () => ({ createRun }) as never,
      () => ({ getModels: sinon.stub().resolves(openaiModelInfo) }) as never,
      { getOptionalString: sinon.stub().returns("openai/gpt-6-astra") } as never,
    );

    await runner.prepare(prepareRequest());
    await runner.start(request());

    sinon.assert.calledOnceWithExactly(createConversation,
      sinon.match({ model: "openai/gpt-6-astra" }), "realtime-media-analysis:analysis-call-1");
    sinon.assert.calledOnceWithExactly(createRun, sinon.match({
      tools: [], content: [{ type: "text", text: "Describe the frame" }, { type: "image", mediaId: "media-1" }],
    }));
  });

  it("fails closed when the configured model does not advertise image input", async () => {
    const runner = createRunner([{ id: "provider/vision", inputModalities: ["text"] }]);

    const error = await runner.prepare(prepareRequest()).catch(value => value);

    expect(error).to.be.instanceOf(RealtimeMediaVisionRunnerError);
    expect(error.code).to.equal("vision_model_not_image_capable");
  });

  it("creates an image-backed run with an advertised vision model", async () => {
    const createConversation = sinon.stub().resolves({ id: "conversation-1" });
    const createRun = sinon.stub().resolves({ runId: "run-1" });
    const runner = createRunner(
      [{ id: "provider/vision", inputModalities: ["text", "image"] }],
      createConversation,
      createRun,
    );

    expect(await runner.prepare(prepareRequest())).to.deep.equal({ conversationId: "conversation-1" });
    expect(await runner.start(request())).to.deep.equal({ runId: "run-1" });
    sinon.assert.calledOnceWithExactly(
      createConversation,
      sinon.match({ model: "provider/vision" }),
      "realtime-media-analysis:analysis-call-1",
    );
    sinon.assert.calledOnceWithExactly(createRun, sinon.match({
      userId: "user-1",
      conversationId: "conversation-1",
      tools: [],
      content: [
        { type: "text", text: "Describe the frame" },
        { type: "image", mediaId: "media-1" },
      ],
    }));
  });

  it("prevents archival of temporary frames and leaves saved evidence on the configured policy", async () => {
    const createRun = sinon.stub().resolves({ runId: "run-1" });
    const runner = createRunner([], sinon.stub(), createRun);

    await runner.start(request());
    await runner.start({ ...request(), retainEvidence: true });

    expect(createRun.firstCall.args[0].execution).to.deep.equal({ context: { mode: "disabled" } });
    expect(createRun.secondCall.args[0]).not.to.have.property("execution");
  });

  it("recovers an existing analysis conversation without creating another", async () => {
    const createConversation = sinon.stub();
    const getConversation = sinon.stub().resolves({ id: "conversation-existing" });
    const runner = new CoreRealtimeMediaVisionRunner(
      () => ({ createConversation, getConversation }) as never,
      () => ({}) as never,
      () => ({
        getModels: sinon.stub().resolves([{ id: "provider/vision", type: "llm", inputModalities: ["text", "image"] }]),
        getDefaultModel: sinon.stub().returns("provider/vision"),
      }) as never,
      { getOptionalString: sinon.stub().returns("provider/vision") } as never,
    );

    expect(await runner.prepare(prepareRequest())).to.deep.equal({ conversationId: "conversation-existing" });
    sinon.assert.notCalled(createConversation);
  });

  it("releases transient run input through the run application boundary", async () => {
    const releaseTransientInputMedia = sinon.stub().resolves(["private-copy"]);
    const runner = new CoreRealtimeMediaVisionRunner(
      () => ({}) as never,
      () => ({ releaseTransientInputMedia }) as never,
      () => ({}) as never,
      {} as never,
    );

    expect(await runner.releaseInputMedia("user-1", "run-1", ["media-1"])).to.deep.equal(["private-copy"]);

    sinon.assert.calledOnceWithExactly(releaseTransientInputMedia, "run-1", "user-1", ["media-1"]);
  });
});

function createRunner(
  models: Array<{ id: string; inputModalities: Array<"text" | "image"> }>,
  createConversation = sinon.stub(),
  createRun = sinon.stub(),
) {
  return new CoreRealtimeMediaVisionRunner(
    () => ({ createConversation, getConversation: sinon.stub().resolves(null) }) as never,
    () => ({ createRun }) as never,
    () => ({
      getModels: sinon.stub().resolves(models.map(model => ({ ...model, type: "llm" }))),
      getDefaultModel: sinon.stub().returns("provider/vision"),
    }) as never,
    { getOptionalString: sinon.stub().returns("provider/vision") } as never,
  );
}

function request() {
  return {
    userId: "user-1",
    sessionId: "session-1",
    conversationId: "conversation-1",
    prompt: "Describe the frame",
    mediaIds: ["media-1"],
    retainEvidence: false,
  };
}

function prepareRequest() {
  return {
    userId: "user-1",
    sessionId: "session-1",
    analysisId: "analysis-call-1",
  };
}
