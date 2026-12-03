import { expect } from "chai";
import { Readable } from "stream";
import sinon from "sinon";

import { AudioProcessingService, YoutubeMediaService } from "../../../domain/ports/services/index.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import SpeechTranscriptionService from "../speech/SpeechTranscriptionService.js";
import { YoutubeVideoTranscriptionService } from "./YoutubeVideoTranscriptionService.js";

describe("YoutubeVideoTranscriptionService", () => {
  let sandbox: sinon.SinonSandbox;
  let youtubeMediaService: YoutubeMediaService;
  let audioService: AudioProcessingService;
  let transcriptionService: sinon.SinonStubbedInstance<SpeechTranscriptionService>;
  let loggerService: LoggerService;
  let service: YoutubeVideoTranscriptionService;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    youtubeMediaService = {
      getTranscript: sandbox.stub(),
      downloadAudioStream: sandbox.stub(),
      getVideoId: sandbox.stub().returns("video-id"),
    };
    audioService = {
      streamToBuffer: sandbox.stub(),
      splitMp3: sandbox.stub(),
      convertToMp3Stream: sandbox.stub(),
      formatToWav: sandbox.stub(),
      floatTo16BitPCM: sandbox.stub(),
      base64EncodePCM16: sandbox.stub(),
    };
    transcriptionService = sandbox.createStubInstance(SpeechTranscriptionService);
    loggerService = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    };
    service = new YoutubeVideoTranscriptionService(
      youtubeMediaService,
      audioService,
      transcriptionService,
      loggerService,
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("returns existing captions without downloading audio", async () => {
    (youtubeMediaService.getTranscript as sinon.SinonStub).resolves("existing transcript");

    const transcript = await service.transcribeYoutubeVideo({ url: "https://youtu.be/video-id" });

    expect(transcript).to.equal("existing transcript");
    expect((youtubeMediaService.downloadAudioStream as sinon.SinonStub).notCalled).to.equal(true);
    expect((audioService.convertToMp3Stream as sinon.SinonStub).notCalled).to.equal(true);
  });

  it("falls back to audio conversion, splitting, and sequential transcription", async () => {
    const rawAudioStream = Readable.from([Buffer.from("raw")]);
    const mp3Stream = Readable.from([Buffer.from("mp3")]);
    const mp3Buffer = Buffer.from("mp3-buffer");
    const segments = [Buffer.from("segment-1"), Buffer.from("segment-2")];

    (youtubeMediaService.getTranscript as sinon.SinonStub).resolves(null);
    (youtubeMediaService.downloadAudioStream as sinon.SinonStub).resolves(rawAudioStream);
    (audioService.convertToMp3Stream as sinon.SinonStub).returns(mp3Stream);
    (audioService.streamToBuffer as sinon.SinonStub).resolves(mp3Buffer);
    (audioService.splitMp3 as sinon.SinonStub).resolves(segments);
    transcriptionService.transcribeAudioFromBuffer.onFirstCall().resolves("first");
    transcriptionService.transcribeAudioFromBuffer.onSecondCall().resolves("second");

    const transcript = await service.transcribeYoutubeVideo({
      url: "https://youtu.be/video-id",
      segmentDurationSeconds: 300,
    });

    expect(transcript).to.equal("first second");
    expect((audioService.convertToMp3Stream as sinon.SinonStub).calledOnceWith(rawAudioStream)).to.equal(true);
    expect((audioService.splitMp3 as sinon.SinonStub).calledOnceWith(mp3Buffer, 300)).to.equal(true);
    expect(transcriptionService.transcribeAudioFromBuffer.firstCall.calledWith(segments[0])).to.equal(true);
    expect(transcriptionService.transcribeAudioFromBuffer.secondCall.calledWith(segments[1])).to.equal(true);
  });
});
