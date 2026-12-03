import { expect } from "chai";
import express, { NextFunction, Request, Response } from "express";
import sinon from "sinon";
import request from "supertest";
import { ConfigService } from "@gaia-framework/config";
import { SpeechController } from "../../../controllers/media/SpeechController.js";
import { AuthMiddleware } from "../../../middleware/AuthMiddleware.js";
import { SpeechRouter } from "./SpeechRouter.js";

describe("SpeechRouter", () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => sandbox.restore());

  function createApp(maxUploadBytes: number) {
    const controller = sandbox.createStubInstance(SpeechController);
    controller.recognize.callsFake(async (_req, res) => {
      res.json({ text: "recognized" });
    });
    const auth = {
      authenticate: sandbox.stub().callsFake(async (
        _req: Request,
        _res: Response,
        next: NextFunction,
      ) => next()),
    } as unknown as AuthMiddleware;
    const config = sandbox.createStubInstance(ConfigService);
    config.getNumber.withArgs("ai.speech.transcription.maxUploadBytes").returns(maxUploadBytes);
    const app = express();
    app.use("/audio/speech", new SpeechRouter(controller, auth, config).router);
    return { app, controller };
  }

  it("serves translation capabilities through the authenticated speech router", async () => {
    const { app, controller } = createApp(1024);
    const catalog = { providers: [{ id: "google" }] };
    controller.translationCapabilities.callsFake((_req, res) => { res.json(catalog); });

    const response = await request(app).get("/audio/speech/translation/capabilities").expect(200);

    expect(response.body).to.deep.equal(catalog);
    expect(controller.translationCapabilities.calledOnce).to.equal(true);
  });

  it("rejects oversized audio before invoking the controller", async () => {
    const { app, controller } = createApp(4);

    const response = await request(app)
      .post("/audio/speech/stt/recognize")
      .attach("audio", Buffer.from("oversized"), "audio.wav")
      .expect(413);

    expect(response.body).to.deep.equal({
      error: "Speech audio exceeds the configured upload limit.",
      code: "speech_input_too_large",
      retryable: false,
    });
    expect(controller.recognize.called).to.equal(false);
  });

  it("preserves both supported multipart field names", async () => {
    const first = createApp(1024);
    await request(first.app)
      .post("/audio/speech/stt/recognize")
      .attach("audio", Buffer.from("audio"), "audio.wav")
      .expect(200);
    expect(first.controller.recognize.calledOnce).to.equal(true);

    const second = createApp(1024);
    await request(second.app)
      .post("/audio/speech/stt/recognize")
      .attach("file", Buffer.from("audio"), "audio.wav")
      .expect(200);
    expect(second.controller.recognize.calledOnce).to.equal(true);
  });

  it('accepts every transcription field with an audio file', async () => {
    const { app, controller } = createApp(1024);
    await request(app).post('/audio/speech/stt/recognize')
      .field('platform', 'openai').field('model', 'gpt-transcribe').field('prompt', 'Context')
      .field('keywords', '["GAIA"]').field('languages', '["en","fr"]').field('stream', 'true')
      .attach('file', Buffer.from('audio'), 'audio.wav').expect(200);
    expect(controller.recognize.calledOnce).to.equal(true);
  });
});
