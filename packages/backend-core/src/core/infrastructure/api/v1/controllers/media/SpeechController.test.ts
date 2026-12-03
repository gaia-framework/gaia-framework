import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { SpeechController } from "./SpeechController.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { SpeechAppService } from "../../../../../application/services/media/SpeechAppService.js";
import { SynthesizeSpeechRequestSchema } from "../../requests/speech/SynthesizeSpeechRequestSchema.js";
import { ZodError } from "zod";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { SpeechAppServiceImpl } from "../../../../../application/services/media/SpeechAppServiceImpl.js";
import { SpeechRecognitionError } from "../../../../../domain/errors/SpeechRecognitionError.js";
import { TranscriptionAppService } from "../../../../../application/services/media/TranscriptionAppService.js";
import { SpeechAudioInspectorImpl } from "../../../../ai/speech/tts/SpeechAudioInspectorImpl.js";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";

describe("SpeechController", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let speechAppServiceStub: sinon.SinonStubbedInstance<SpeechAppService>;
  let controller: SpeechController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;
  let headers: Record<string, any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerServiceStub = sandbox.createStubInstance(WinstonLoggerService);
    speechAppServiceStub = sandbox.createStubInstance(SpeechAppServiceImpl);
    // Exercise the compatibility path for an existing buffer-only service.
    speechAppServiceStub.synthesizeResult = undefined;

    const transcription = sandbox.createStubInstance(TranscriptionAppService);
    transcription.transcribe.callsFake(async (...args) => ({
      text: await speechAppServiceStub.recognize(...args),
    }));
    controller = new SpeechController(
      speechAppServiceStub,
      loggerServiceStub,
      transcription,
      new SpeechAudioInspectorImpl(),
    );

    req = nodeMocksHttp.createRequest();
    res = nodeMocksHttp.createResponse({ eventEmitter: EventEmitter });

    // Properly mock headers for set/getHeader
    headers = {};
    sinon.stub(res, "set").callsFake(function (keyOrObj: any, value?: any) {
      if (typeof keyOrObj === "string") {
        headers[keyOrObj] = value;
      } else if (typeof keyOrObj === "object") {
        Object.assign(headers, keyOrObj);
      }
      return res;
    });
    sinon.stub(res, "getHeader").callsFake(function (...args: unknown[]) {
      return headers[args[0] as string];
    });

    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
    sinon.stub(res, "send").callsFake(function (payload) {
      res._sentPayload = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("synthesize", () => {
    it("derives safe MP3 headers from bytes rather than enhanced-service metadata", async () => {
      req.userId = "user1";
      req.body = { text: "synthetic", voiceName: "Kore", platform: "google" };
      const audio = readFileSync(
        new URL("../../../../../../../test/fixtures/speech/tone-no-id3.mp3", import.meta.url),
      );
      speechAppServiceStub.synthesizeResult =
        sandbox.createStubInstance(SpeechAppServiceImpl).synthesizeResult;
      speechAppServiceStub.synthesizeResult.resolves({
        audio,
        mimeType: "audio/wav",
        extension: "wav\r\nUnsafe: yes",
      });
      await controller.synthesize(req as any, res as any);
      expect(res._sentPayload).to.deep.equal(audio);
      expect(headers["Content-Type"]).to.equal("audio/mpeg");
      expect(headers["Content-Disposition"]).to.equal('inline; filename="speech.mp3"');
      sinon.assert.notCalled(speechAppServiceStub.synthesize);
    });

    it("cancels on disconnect and suppresses late successful output", async () => {
      req.userId = "user1";
      req.body = { text: "synthetic", voiceName: "Kore" };
      let finish!: (value: Buffer) => void;
      speechAppServiceStub.synthesize.callsFake(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const pending = controller.synthesize(req as any, res as any);
      await Promise.resolve();
      const signal = speechAppServiceStub.synthesize.firstCall.args[6]?.abortSignal;
      res.emit("close");
      expect(signal?.aborted).to.equal(true);
      finish(Buffer.from("unknown-custom-binary"));
      await pending;
      expect(res._sentPayload).to.be.undefined;
      expect(res.listenerCount("close")).to.equal(0);
    });

    it("rejects empty output without returning successful audio or raw provider details", async () => {
      req.userId = "user1";
      req.body = { text: "synthetic", voiceName: "Kore" };
      speechAppServiceStub.synthesize.resolves(Buffer.alloc(0));
      await controller.synthesize(req as any, res as any);
      expect(res.statusCode).to.equal(502);
      expect(res._getJSON.code).to.equal("speech_synthesis_invalid_output");
      expect(res._sentPayload).to.be.undefined;
    });

    it("should return 400 if validation fails", async () => {
      req.body = {}; // invalid body
      req.userId = "user1";
      sandbox.stub(SynthesizeSpeechRequestSchema, "parse").throws(new ZodError([]));
      await controller.synthesize(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.equal("Invalid speech synthesis request.");
    });

    it("should call speechAppService.synthesize and return audio", async () => {
      req.body = {
        text: "hello",
        voiceName: "voice1",
        platform: "azure",
        model: "modelA",
        instructions: "instructions",
      };
      req.userId = "user1";
      const audioBuffer = Buffer.from("audio");
      sandbox.stub(SynthesizeSpeechRequestSchema, "parse").returns(req.body);
      speechAppServiceStub.synthesize.resolves(audioBuffer);

      await controller.synthesize(req as any, res as any);

      expect(
        speechAppServiceStub.synthesize.calledOnceWith(
          "hello",
          "user1",
          "voice1",
          "azure",
          "modelA",
          "instructions",
        ),
      ).to.equal(true);
      expect(res._sentPayload).to.deep.equal(audioBuffer);
      expect(res.getHeader("Content-Type")).to.equal("application/octet-stream");
      expect(res.getHeader("Content-Length")).to.equal(audioBuffer.length);
    });

    it("should handle errors and log them", async () => {
      req.body = {
        text: "hello",
        voiceName: "voice1",
        platform: "azure",
        model: "modelA",
        instructions: "instructions",
      };
      sandbox.stub(SynthesizeSpeechRequestSchema, "parse").returns(req.body);
      req.userId = "user1";
      speechAppServiceStub.synthesize.rejects(new Error("fail"));

      await controller.synthesize(req as any, res as any);

      expect(loggerServiceStub.warn.calledWithMatch("Speech synthesis failed")).to.equal(true);
      expect(res.statusCode).to.equal(502);
      expect(res._getJSON.error).to.equal("The speech provider could not complete the request.");
    });
  });

  describe("recognize", () => {
    it("should return 400 if no files are uploaded", async () => {
      req.files = undefined;
      await controller.recognize(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.code).to.equal("speech_input_missing");
    });

    it("should return 400 if audio file is empty", async () => {
      req.files = { audio: [{ buffer: Buffer.alloc(0) }] };
      await controller.recognize(req as any, res as any);
      expect(res.statusCode).to.equal(422);
      expect(res._getJSON.code).to.equal("speech_input_invalid");
    });

    it("should call speechAppService.recognize and return text", async () => {
      const audioBuffer = Buffer.from("audio");
      req.files = {
        audio: [{ buffer: audioBuffer, originalname: "voice.wav", mimetype: "audio/wav" }],
      };
      req.body = { platform: "groq", model: "whisper-large-v3" };
      speechAppServiceStub.recognize.resolves("recognized text");

      await controller.recognize(req as any, res as any);

      expect(
        speechAppServiceStub.recognize.calledOnceWithExactly(
          audioBuffer,
          "groq",
          "whisper-large-v3",
          sinon.match({
            fileName: "voice.wav",
            mimeType: "audio/wav",
            abortSignal: sinon.match.instanceOf(AbortSignal),
          }),
        ),
      ).to.equal(true);
      expect(res._getJSON.text).to.equal("recognized text");
    });

    it("should use the configured default provider when platform and model are omitted", async () => {
      const audioBuffer = Buffer.from("audio");
      req.files = { audio: [{ buffer: audioBuffer }] };
      req.body = {};
      speechAppServiceStub.recognize.resolves("recognized text");

      await controller.recognize(req as any, res as any);

      expect(
        speechAppServiceStub.recognize.calledOnceWithExactly(
          audioBuffer,
          undefined,
          undefined,
          sinon.match({ abortSignal: sinon.match.instanceOf(AbortSignal) }),
        ),
      ).to.equal(true);
    });

    it("should return 400 for invalid STT options", async () => {
      req.files = { audio: [{ buffer: Buffer.from("audio") }] };
      req.body = { platform: "" };

      await controller.recognize(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(speechAppServiceStub.recognize.called).to.equal(false);
    });

    it("should check 'file' field if 'audio' is not present", async () => {
      const audioBuffer = Buffer.from("audio");
      req.files = { file: [{ buffer: audioBuffer }] };
      speechAppServiceStub.recognize.resolves("recognized text");

      await controller.recognize(req as any, res as any);

      expect(speechAppServiceStub.recognize.calledOnceWith(audioBuffer)).to.equal(true);
      expect(res._getJSON.text).to.equal("recognized text");
    });

    it("should handle errors and log them", async () => {
      req.files = { audio: [{ buffer: Buffer.from("audio") }] };
      speechAppServiceStub.recognize.rejects(new Error("fail"));

      await controller.recognize(req as any, res as any);

      expect(
        loggerServiceStub.error.calledWith("Unexpected speech recognition failure", {
          category: "unexpected",
        }),
      ).to.equal(true);
      expect(res.statusCode).to.equal(500);
      expect(res._getJSON).to.deep.equal({
        error: "Speech transcription failed unexpectedly.",
        code: "speech_recognition_failed",
        retryable: false,
      });
    });

    it("preserves typed sanitized speech recognition failures", async () => {
      req.files = { audio: [{ buffer: Buffer.from("audio") }] };
      speechAppServiceStub.recognize.rejects(
        new SpeechRecognitionError({
          code: "speech_recognition_timeout",
          category: "timeout",
          message: "Speech transcription timed out.",
          retryable: true,
          statusCode: 504,
        }),
      );

      await controller.recognize(req as any, res as any);

      expect(res.statusCode).to.equal(504);
      expect(res._getJSON).to.deep.equal({
        error: "Speech transcription timed out.",
        code: "speech_recognition_timeout",
        retryable: true,
      });
    });
  });
});
