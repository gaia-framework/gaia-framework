import { expect } from "chai";
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { ReadableStream } from "stream/web";
import sinon from "sinon";
import { Platform, type Innertube } from "youtubei.js";
import { ConfigService } from "@gaia-framework/config";
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';

import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { YoutubeJsMediaService } from "./YoutubeJsMediaService.js";

describe("YoutubeJsMediaService", () => {
  let service: YoutubeJsMediaService;
  let sandbox: sinon.SinonSandbox;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let originalEval: typeof Platform.shim.eval;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    const loggerService: LoggerService = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    };

    originalEval = Platform.shim.eval;
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalNumber.withArgs('ai.youtube.decipherTimeoutMs').returns(20);
    service = new YoutubeJsMediaService(loggerService, config);
    (service as any).configureJavascriptEvaluator(Platform);
  });

  afterEach(() => {
    Platform.shim.eval = originalEval;
    sandbox.restore();
  });

  it("uses the calling backend's decipher configuration across overlapping requests", async () => {
    const otherConfig = sandbox.createStubInstance(ConfigService);
    otherConfig.getOptionalNumber.withArgs('ai.youtube.decipherTimeoutMs').returns(2_000);
    const other = new YoutubeJsMediaService({ info() {}, warn() {}, error() {}, debug() {} }, otherConfig);
    const client = {
      async getInfo(videoId: string) {
        await Promise.resolve();
        const result = await Platform.shim.eval({ output: "return { n: 'media' };", exported: [] }, {});
        expect(result).to.deep.equal({ n: 'media' });
        return { getTranscript: async () => ({
          transcript: { content: { body: { initial_segments: [{ snippet: { text: videoId } }] } } },
        }) };
      },
    };
    for (const backend of [service, other]) {
      sandbox.stub(backend as any, 'createYoutubeClient').callsFake(async () => {
        (backend as any).configureJavascriptEvaluator(Platform);
        return client;
      });
    }

    expect(await service.getTranscript("first")).to.equal("first");
    expect(await other.getTranscript("second")).to.equal("second");
    expect(await Promise.all([service.getTranscript("first-again"), other.getTranscript("second-again")]))
      .to.deep.equal(["first-again", "second-again"]);
    expect(config.getOptionalNumber.callCount).to.equal(2);
    expect(otherConfig.getOptionalNumber.callCount).to.equal(2);
  });

  it("extracts video IDs from common YouTube URL forms", () => {
    expect(service.getVideoId("https://www.youtube.com/watch?v=M8NSViLQFIs&t=10s")).to.equal("M8NSViLQFIs");
    expect(service.getVideoId("https://youtu.be/M8NSViLQFIs?si=abc123")).to.equal("M8NSViLQFIs");
    expect(service.getVideoId("https://www.youtube.com/shorts/M8NSViLQFIs")).to.equal("M8NSViLQFIs");
    expect(service.getVideoId("https://www.youtube.com/embed/M8NSViLQFIs")).to.equal("M8NSViLQFIs");
  });

  it("keeps raw video IDs unchanged", () => {
    expect(service.getVideoId("M8NSViLQFIs")).to.equal("M8NSViLQFIs");
  });

  for (const output of ['while (true) {}', 'Promise.resolve().then(() => { while (true) {} }); return {};']) {
    it(`interrupts stuck decipher work, including microtasks: ${output}`, () => {
      expect(() => Platform.shim.eval({ output, exported: [] }, {})).to.throw(/timed out/);
    });
  }

  it('rejects empty decipher scripts', () => {
    expect(() => Platform.shim.eval({ output: '', exported: [] }, {})).to.throw(/empty decipher/);
  });

  it('falls back after initialization failure and retries initialization on the next request', async () => {
    sandbox.stub(globalThis, 'fetch').rejects(new Error('Network is forbidden in this unit fixture'));
    const create = sandbox.stub(service as any, 'createYoutubeClient');
    create.onFirstCall().rejects(new Error('initialization failed'));
    create.onSecondCall().resolves({ getStreamingData: sandbox.stub().rejects(new Error('no format')) } as unknown as Innertube);
    const fallback = sandbox.stub(service as any, 'downloadAudioStreamWithYtDlp').callsFake(async () => PassThrough.from(['complete audio']));
    for (let i = 0; i < 2; i++) {
      const stream = await service.downloadAudioStream('video-id');
      const chunks = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      expect(Buffer.concat(chunks).toString()).to.equal('complete audio');
    }
    expect(create.callCount).to.equal(2);
    expect(fallback.callCount).to.equal(2);
  });

  it('reports both initialization and fallback errors', async () => {
    sandbox.stub(globalThis, 'fetch').rejects(new Error('Network is forbidden in this unit fixture'));
    sandbox.stub(service as any, 'createYoutubeClient').rejects(new Error('initialization failed'));
    sandbox.stub(service as any, 'downloadAudioStreamWithYtDlp').rejects(new Error('yt-dlp missing'));
    try {
      await service.downloadAudioStream('video-id');
      expect.fail('expected failure');
    } catch (error) {
      expect((error as Error).message).to.include('initialization failed').and.include('yt-dlp missing');
    }
  });

  it('reaches yt-dlp when real decipher execution times out', async () => {
    const client = { getStreamingData: async () => Platform.shim.eval({ output: 'while (true) {}', exported: [] }, {}) };
    (service as any).youtubeClientPromise = Promise.resolve(client);
    const fallback = sandbox.stub(service as any, 'downloadAudioStreamWithYtDlp').resolves(Readable.from(['fallback audio']));
    const stream = await service.downloadAudioStream('video-id');
    const chunks = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString()).to.equal('fallback audio');
    expect(fallback.calledOnce).to.equal(true);
  });

  it('terminates a real fallback process when its consumer cancels', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => process.stdout.write("audio"), 20)'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    try {
      const stream = await (service as any).waitForYtDlpOutput(child, 'fixture') as Readable;
      stream.destroy();
      await closed;
      expect(child.killed).to.equal(true);
    } finally {
      if (child.exitCode === null && !child.killed) child.kill();
    }
  });

  it("configures YouTube.js decipher script evaluation", async () => {
    const result = await Platform.shim.eval({
      output: "return { n: decodeURIComponent('abc'), sig: encodeURIComponent('xyz') };",
      exported: [],
    }, {});

    expect(result).to.deep.equal({ n: "abc", sig: "xyz" });
  });

  it("uses complete YouTube caption tracks before transcript panel fallback", async () => {
    const youtubeClient = {
      getInfo: sandbox.stub().resolves({
        captions: {
          caption_tracks: [{
            language_code: "en",
            base_url: "https://example.com/timedtext?v=video-id",
          }],
        },
        getTranscript: sandbox.stub(),
      }),
    };
    const fetchStub = sandbox.stub(globalThis, "fetch").resolves(new Response(JSON.stringify({
      events: [
        { segs: [{ utf8: "first" }, { utf8: " line" }] },
        { segs: [{ utf8: "second line" }] },
      ],
    }), { status: 200 }));

    (service as any).youtubeClientPromise = Promise.resolve(youtubeClient);

    const transcript = await service.getTranscript("https://youtu.be/M8NSViLQFIs");

    expect(transcript).to.equal("first line second line");
    expect(youtubeClient.getInfo.calledOnceWith("M8NSViLQFIs")).to.equal(true);
    expect(youtubeClient.getInfo.firstCall.returnValue).to.not.be.undefined;
    expect(fetchStub.calledOnce).to.equal(true);
    expect((fetchStub.firstCall.args[0] as URL).searchParams.get("fmt")).to.equal("json3");
  });

  it("downloads audio with clients that return fetchable stream URLs", async () => {
    const youtubeClient = {
      getStreamingData: sandbox.stub().resolves({
        url: "https://example.com/audio.mp4",
        content_length: 3,
        itag: 140,
        mime_type: "audio/mp4",
      }),
    };
    sandbox.stub(globalThis, "fetch").resolves(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    }), { status: 200 }));

    (service as any).youtubeClientPromise = Promise.resolve(youtubeClient);

    const stream = await service.downloadAudioStream("https://youtu.be/M8NSViLQFIs");

    expect(stream).to.not.be.undefined;
    expect(youtubeClient.getStreamingData.calledOnce).to.equal(true);
    expect(youtubeClient.getStreamingData.firstCall.args[1]).to.include({
      client: "MWEB",
      type: "audio",
      quality: "best",
      format: "mp4",
    });
  });

  it("falls back to the next audio client when a client cannot download", async () => {
    const youtubeClient = {
      getStreamingData: sandbox.stub(),
    };

    youtubeClient.getStreamingData.onFirstCall().resolves({
      url: "https://example.com/forbidden.mp4",
      content_length: 3,
      itag: 140,
      mime_type: "audio/mp4",
    });
    youtubeClient.getStreamingData.onSecondCall().resolves({
      url: "https://example.com/audio.mp4",
      content_length: 3,
      itag: 140,
      mime_type: "audio/mp4",
    });
    const fetchStub = sandbox.stub(globalThis, "fetch");
    fetchStub.onFirstCall().resolves(new Response(null, { status: 403, statusText: "Forbidden" }));
    fetchStub.onSecondCall().resolves(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    }), { status: 200 }));

    (service as any).youtubeClientPromise = Promise.resolve(youtubeClient);

    await service.downloadAudioStream("https://youtu.be/M8NSViLQFIs");

    expect(youtubeClient.getStreamingData.callCount).to.equal(2);
    expect(youtubeClient.getStreamingData.firstCall.args[1].client).to.equal("MWEB");
    expect(youtubeClient.getStreamingData.secondCall.args[1].client).to.equal("IOS");
  });

  it("falls back when a later audio range cannot download", async () => {
    const youtubeClient = {
      getStreamingData: sandbox.stub(),
    };

    youtubeClient.getStreamingData.onFirstCall().resolves({
      url: "https://example.com/first-client.mp4",
      content_length: 2 * 1024 * 1024,
      itag: 140,
      mime_type: "audio/mp4",
    });
    youtubeClient.getStreamingData.onSecondCall().resolves({
      url: "https://example.com/second-client.mp4",
      content_length: 3,
      itag: 140,
      mime_type: "audio/mp4",
    });
    const fetchStub = sandbox.stub(globalThis, "fetch");
    fetchStub.onFirstCall().resolves(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      },
    }), { status: 200 }));
    fetchStub.onSecondCall().resolves(new Response(null, { status: 403, statusText: "Forbidden" }));
    fetchStub.onThirdCall().resolves(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    }), { status: 200 }));

    (service as any).youtubeClientPromise = Promise.resolve(youtubeClient);

    await service.downloadAudioStream("https://youtu.be/M8NSViLQFIs");

    expect(youtubeClient.getStreamingData.callCount).to.equal(2);
    expect(youtubeClient.getStreamingData.secondCall.args[1].client).to.equal("IOS");
  });

  it("uses yt-dlp when YouTube.js cannot download a complete audio stream", async () => {
    const youtubeClient = {
      getStreamingData: sandbox.stub().resolves({
        url: "https://example.com/restricted.mp4",
        content_length: 2 * 1024 * 1024,
        itag: 140,
        mime_type: "audio/mp4",
      }),
    };
    sandbox.stub(globalThis, "fetch").resolves(new Response(null, { status: 403, statusText: "Forbidden" }));

    const ytDlpProcess = new EventEmitter() as any;
    ytDlpProcess.stdout = new PassThrough();
    ytDlpProcess.stderr = new PassThrough();
    ytDlpProcess.exitCode = null;
    ytDlpProcess.killed = false;
    ytDlpProcess.kill = sandbox.stub();

    const spawnYtDlpStub = sandbox.stub(service as any, "spawnYtDlp").returns(ytDlpProcess);
    (service as any).youtubeClientPromise = Promise.resolve(youtubeClient);

    const streamPromise = service.downloadAudioStream("M8NSViLQFIs");

    ytDlpProcess.stdout.write(Buffer.from("yt-dlp-audio"));
    ytDlpProcess.stdout.end();
    ytDlpProcess.exitCode = 0;
    ytDlpProcess.emit("close", 0);

    const stream = await streamPromise;
    const chunks: Buffer[] = [];

    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    expect(Buffer.concat(chunks).toString()).to.equal("yt-dlp-audio");
    expect(youtubeClient.getStreamingData.callCount).to.equal(3);
    expect(spawnYtDlpStub.calledOnce).to.equal(true);
    expect(spawnYtDlpStub.firstCall.args[0]).to.deep.equal([
      "--no-playlist",
      "--format",
      "bestaudio[ext=m4a]/bestaudio/best",
      "--output",
      "-",
      "--no-progress",
      "https://www.youtube.com/watch?v=M8NSViLQFIs",
    ]);
  });
});
