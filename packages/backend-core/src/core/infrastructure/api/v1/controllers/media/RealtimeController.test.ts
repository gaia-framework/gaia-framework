import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { RealtimeController } from "./RealtimeController.js";
import { SpeechProviderFactory } from "../../../../../domain/factories/speech/SpeechProviderFactory.js";
import { OpenAIRealtimeProvider } from "../../../../ai/llm/providers/openai/realtime/OpenAIRealtimeProvider.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";

describe("RealtimeController", () => {
  let sandbox: sinon.SinonSandbox;
  let speechProviderFactoryStub: sinon.SinonStubbedInstance<SpeechProviderFactory>;
  let controller: RealtimeController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    speechProviderFactoryStub = sandbox.createStubInstance(SpeechProviderFactory);
    controller = new RealtimeController(speechProviderFactoryStub);

    req = nodeMocksHttp.createRequest();
    res = nodeMocksHttp.createResponse();
    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
    sinon.stub(res, "send").callsFake(function (payload) {
      res._getData = () => payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("returns realtime providers from the speech provider factory", async () => {
    const providers = [{
      name: "xai",
      enabled: true,
      defaultModel: "grok-voice-think-fast-1.0",
      models: [{ id: "grok-voice-think-fast-1.0", displayName: "Grok Voice Think Fast 1.0" }],
      defaultVoice: "eve",
      voices: [{ id: "eve", displayName: "Eve" }],
    }];
    speechProviderFactoryStub.listRealtimeProviders.returns(providers);

    await controller.getProviders(req, res);

    expect(res.statusCode).to.equal(200);
    expect(res._getJSON).to.deep.equal({ providers });
  });

  it("returns 500 when provider metadata cannot be loaded", async () => {
    speechProviderFactoryStub.listRealtimeProviders.throws(new Error("fail"));

    await controller.getProviders(req, res);

    expect(res.statusCode).to.equal(500);
    expect(res._getJSON).to.deep.equal({ error: "Internal Server Error" });
  });

  it("returns AppError status and payload for invalid realtime session input", async () => {
    const provider = {
      createRealtimeSession: sandbox.stub().rejects(new AppError(400, "Invalid realtime voice 'not-a-voice' for provider 'openai'.", {
        code: 'invalid_realtime_voice',
        details: {
          provider: 'openai',
          voice: 'not-a-voice',
        },
      })),
    } as unknown as OpenAIRealtimeProvider;
    speechProviderFactoryStub.getRealtimeSpeechProvider.returns(provider);
    req.body = { voice: "not-a-voice" };

    await controller.createSession(req, res);

    expect(res.statusCode).to.equal(400);
    expect(res._getJSON).to.deep.equal({
      error: "Invalid realtime voice 'not-a-voice' for provider 'openai'.",
      code: 'invalid_realtime_voice',
      status: 400,
      details: {
        provider: 'openai',
        voice: 'not-a-voice',
      },
    });
  });

  it("returns 400 when WebRTC offer is missing", async () => {
    req.body = { model: "gpt-realtime" };

    await controller.handleWebRtcOffer(req, res);

    expect(res.statusCode).to.equal(400);
    expect(res._getJSON).to.deep.equal({ error: "WebRTC offer must be a non-empty SDP string." });
    sinon.assert.notCalled(speechProviderFactoryStub.getRealtimeSpeechProvider);
  });

  it("normalizes session config while preserving the SDP bytes", async () => {
    const provider = {
      handleWebRtcOffer: sandbox.stub().resolves("answer-sdp"),
    } as unknown as OpenAIRealtimeProvider;
    speechProviderFactoryStub.getRealtimeSpeechProvider.returns(provider);
    req.body = {
      offer: "  v=0\r\n  ",
      instructions: "Be concise",
      tools: [{ name: " open_url " }, { name: "" }, { id: "bad" }, null],
      model: "gpt-realtime",
      voice: "marin",
      useAudio: false,
    };

    await controller.handleWebRtcOffer(req, res);

    expect(res.statusCode).to.equal(200);
    sinon.assert.calledOnceWithExactly(
      provider.handleWebRtcOffer as sinon.SinonStub,
      "  v=0\r\n  ",
      {
        instructions: "Be concise",
        useUserInstructions: undefined,
        tools: [{ name: "open_url" }],
        model: "gpt-realtime",
        voice: "marin",
        useAudio: false,
      }
    );
  });
});
