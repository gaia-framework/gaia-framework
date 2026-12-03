import { inject, injectable } from "inversify";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { runInNewContext } from "node:vm";
import { PassThrough, Readable } from "node:stream";
import type { Innertube, Platform } from "youtubei.js";
import { ConfigService } from "@gaia-framework/config";

import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { YoutubeMediaService } from "../../../domain/ports/services/media/YoutubeMediaService.js";

type YoutubeAudioClient = "MWEB" | "IOS" | "ANDROID";

interface YoutubeTimedTextResponse {
  events?: Array<{
    segs?: Array<{
      utf8?: string;
    }>;
  }>;
}

// YouTube.js shares its evaluator across clients, including separate embedded GAIA backends.
const youtubeConfig = new AsyncLocalStorage<ConfigService>();

@injectable()
export class YoutubeJsMediaService implements YoutubeMediaService {
  private readonly AUDIO_RANGE_CHUNK_SIZE_BYTES = 1024 * 1024;
  private readonly AUDIO_DOWNLOAD_CLIENTS: YoutubeAudioClient[] = ["MWEB", "IOS", "ANDROID"];

  private youtubeClientPromise?: ReturnType<typeof Innertube.create>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  getVideoId(videoUrlOrId: string): string {
    try {
      const url = new URL(videoUrlOrId);

      if (url.hostname.includes("youtu.be")) {
        const id = url.pathname.split("/").filter(Boolean)[0];
        if (id) return id;
      }

      const watchId = url.searchParams.get("v");
      if (watchId) return watchId;

      const shortsMatch = url.pathname.match(/\/shorts\/([^/?]+)/);
      if (shortsMatch?.[1]) return shortsMatch[1];

      const embedMatch = url.pathname.match(/\/embed\/([^/?]+)/);
      if (embedMatch?.[1]) return embedMatch[1];
    } catch {
      // Input may already be a raw video id.
    }

    return videoUrlOrId;
  }

  async getTranscript(videoUrlOrId: string): Promise<string | null> {
    const videoId = this.getVideoId(videoUrlOrId);

    try {
      const info = await this.withYoutubeClient(youtube => youtube.getInfo(videoId));
      const captionTrackTranscript = await this.getCaptionTrackTranscript(info, videoId);

      if (captionTrackTranscript) {
        return captionTrackTranscript;
      }

      const transcriptInfo = await info.getTranscript();
      const segments = (transcriptInfo as any)?.transcript?.content?.body?.initial_segments ?? [];
      const transcript = segments
        .map((segment: any) => this.extractSegmentText(segment))
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

      if (!transcript) {
        this.loggerService.info(`YouTube transcript response was empty for videoId=${videoId}`);
        return null;
      }

      this.loggerService.info(`Found existing YouTube transcript for videoId=${videoId}, length=${transcript.length}`);
      return transcript;
    } catch (error: any) {
      this.loggerService.info(`No usable YouTube transcript found for videoId=${videoId}: ${error?.message ?? error}`);
      return null;
    }
  }

  async downloadAudioStream(videoUrlOrId: string): Promise<NodeJS.ReadableStream> {
    const videoId = this.getVideoId(videoUrlOrId);

    this.loggerService.info(`Downloading YouTube audio stream for videoId=${videoId}`);

    let lastError: unknown;
    try {
      return await this.withYoutubeClient(youtube => this.downloadAudioStreamWithYoutubeJs(youtube, videoId));
    } catch (error) {
      lastError = error;
    }

    try {
      this.loggerService.info(`Falling back to yt-dlp audio download for videoId=${videoId}`);
      return await this.downloadAudioStreamWithYtDlp(videoUrlOrId, videoId);
    } catch (error: any) {
      const youtubeJsMessage = lastError instanceof Error ? lastError.message : String(lastError ?? "unknown error");
      const ytDlpMessage = error instanceof Error ? error.message : String(error ?? "unknown error");

      throw new Error(
        `Unable to download complete YouTube audio stream for videoId=${videoId}. ` +
        `YouTube.js error: ${youtubeJsMessage}. yt-dlp error: ${ytDlpMessage}`,
        { cause: error },
      );
    }
  }

  private async downloadAudioStreamWithYoutubeJs(
    youtube: Awaited<ReturnType<typeof Innertube.create>>,
    videoId: string,
  ): Promise<NodeJS.ReadableStream> {
    let lastError: unknown;
    for (const client of this.AUDIO_DOWNLOAD_CLIENTS) {
      try {
        return await this.downloadAudioStreamForClient(youtube, videoId, client);
      } catch (error) {
        lastError = error;
        this.loggerService.warn(
          `Unable to download YouTube audio stream for videoId=${videoId} using client=${client}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    throw lastError;
  }

  private async downloadAudioStreamForClient(
    youtube: Awaited<ReturnType<typeof Innertube.create>>,
    videoId: string,
    client: YoutubeAudioClient,
  ): Promise<NodeJS.ReadableStream> {
    const format = await youtube.getStreamingData(videoId, {
      client,
      type: "audio",
      quality: "best",
      format: "mp4",
    });

    if (!format.url) {
      throw new Error(`YouTube audio format did not include a stream URL for client=${client}`);
    }

    if (!format.content_length) {
      throw new Error(`YouTube audio format did not include content length for client=${client}`);
    }

    this.loggerService.info(
      `Downloaded YouTube audio stream. videoId=${videoId}, client=${client}, itag=${format.itag}, mime=${format.mime_type}`,
    );

    const firstRangeEnd = Math.min(this.AUDIO_RANGE_CHUNK_SIZE_BYTES - 1, format.content_length - 1);
    const firstResponse = await this.fetchAudioRange(format.url, 0, firstRangeEnd, client);
    const prefetchedResponses = [firstResponse];

    if (format.content_length > this.AUDIO_RANGE_CHUNK_SIZE_BYTES) {
      const secondRangeEnd = Math.min((this.AUDIO_RANGE_CHUNK_SIZE_BYTES * 2) - 1, format.content_length - 1);
      prefetchedResponses.push(
        await this.fetchAudioRange(format.url, this.AUDIO_RANGE_CHUNK_SIZE_BYTES, secondRangeEnd, client),
      );
    }

    return Readable.from(
      this.streamAudioUrlInRanges(format.url, format.content_length, client, prefetchedResponses),
      { objectMode: false },
    );
  }

  private async *streamAudioUrlInRanges(
    url: string,
    contentLength: number,
    client: YoutubeAudioClient,
    prefetchedResponses: Response[],
  ): AsyncGenerator<Buffer> {
    for (const response of prefetchedResponses) {
      yield* this.readResponseBody(response, client);
    }

    for (let rangeStart = prefetchedResponses.length * this.AUDIO_RANGE_CHUNK_SIZE_BYTES; rangeStart < contentLength; rangeStart += this.AUDIO_RANGE_CHUNK_SIZE_BYTES) {
      const rangeEnd = Math.min(rangeStart + this.AUDIO_RANGE_CHUNK_SIZE_BYTES - 1, contentLength - 1);
      const response = await this.fetchAudioRange(url, rangeStart, rangeEnd, client);

      yield* this.readResponseBody(response, client);
    }
  }

  private async fetchAudioRange(
    url: string,
    rangeStart: number,
    rangeEnd: number,
    client: YoutubeAudioClient,
  ): Promise<Response> {
    const rangeUrl = new URL(url);
    rangeUrl.searchParams.set("range", `${rangeStart}-${rangeEnd}`);

    const response = await fetch(rangeUrl, {
      method: "GET",
      headers: {
        origin: "https://www.youtube.com",
        referer: "https://www.youtube.com/",
      },
    });

    if (!response.ok) {
      throw new Error(`YouTube audio range fetch failed for client=${client}: ${response.status} ${response.statusText}`);
    }

    return response;
  }

  private async *readResponseBody(response: Response, client: YoutubeAudioClient): AsyncGenerator<Buffer> {
    if (!response.body) {
      throw new Error(`YouTube audio range response body was empty for client=${client}`);
    }

    for await (const chunk of Readable.fromWeb(response.body as ReadableStream<Uint8Array>)) {
      yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
  }

  private withYoutubeClient<T>(read: (youtube: Awaited<ReturnType<typeof Innertube.create>>) => Promise<T>): Promise<T> {
    return youtubeConfig.run(this.configService, async () => read(await this.getYoutubeClient()));
  }

  private async getYoutubeClient() {
    if (!this.youtubeClientPromise) {
      this.youtubeClientPromise = this.createYoutubeClient().catch((error: unknown) => {
        // A transient initialization/decipher failure must not poison future requests.
        this.youtubeClientPromise = undefined;
        throw error;
      });
    }

    return this.youtubeClientPromise;
  }

  private async createYoutubeClient() {
    const { Innertube, Platform, UniversalCache } = await import("youtubei.js");
    this.configureJavascriptEvaluator(Platform);
    return Innertube.create({
      cache: new UniversalCache(false),
      generate_session_locally: true,
    });
  }

  private async downloadAudioStreamWithYtDlp(videoUrlOrId: string, videoId: string): Promise<NodeJS.ReadableStream> {
    const videoUrl = this.toYoutubeWatchUrl(videoUrlOrId, videoId);
    const ytDlpProcess = this.spawnYtDlp([
      "--no-playlist",
      "--format",
      "bestaudio[ext=m4a]/bestaudio/best",
      "--output",
      "-",
      "--no-progress",
      videoUrl,
    ]);

    return await this.waitForYtDlpOutput(ytDlpProcess, videoId);
  }

  private spawnYtDlp(args: string[]): ChildProcessByStdio<null, Readable, Readable> {
    return spawn("yt-dlp", args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  private async waitForYtDlpOutput(
    ytDlpProcess: ChildProcessByStdio<null, Readable, Readable>,
    videoId: string,
  ): Promise<NodeJS.ReadableStream> {
    const output = new PassThrough();
    let stderr = "";
    let settled = false;

    ytDlpProcess.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-8_000);
    });

    output.on("close", () => {
      if (ytDlpProcess.exitCode === null && !ytDlpProcess.killed && !ytDlpProcess.stdout.readableEnded) {
        ytDlpProcess.kill("SIGTERM");
      }
    });

    return await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
      ytDlpProcess.once("error", (error: NodeJS.ErrnoException) => {
        const message = error.code === "ENOENT"
          ? "yt-dlp was not found on PATH. Install yt-dlp to enable captionless YouTube audio transcription."
          : `yt-dlp failed to start: ${error.message}`;

        if (!settled) {
          settled = true;
          reject(new Error(message));
          return;
        }

        output.destroy(new Error(message));
      });

      ytDlpProcess.stdout.once("data", (chunk) => {
        settled = true;
        output.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        ytDlpProcess.stdout.pipe(output);
        resolve(output);
      });

      ytDlpProcess.once("close", (code) => {
        if (code === 0) {
          if (!settled) {
            settled = true;
            reject(new Error(`yt-dlp produced no audio output for videoId=${videoId}.`));
          }
          return;
        }

        const error = new Error(`yt-dlp failed for videoId=${videoId} with code=${code}: ${stderr.trim()}`);

        if (!settled) {
          settled = true;
          reject(error);
          return;
        }

        output.destroy(error);
      });
    });
  }

  private toYoutubeWatchUrl(videoUrlOrId: string, videoId: string): string {
    try {
      return new URL(videoUrlOrId).toString();
    } catch {
      return `https://www.youtube.com/watch?v=${videoId}`;
    }
  }

  private async getCaptionTrackTranscript(info: any, videoId: string): Promise<string | null> {
    const captionTracks = info?.captions?.caption_tracks ?? [];
    const captionTrack = captionTracks.find((track: any) => track?.language_code?.startsWith("en")) ?? captionTracks[0];

    if (!captionTrack?.base_url) {
      return null;
    }

    const captionUrl = new URL(captionTrack.base_url);
    captionUrl.searchParams.set("fmt", "json3");

    const response = await fetch(captionUrl);

    if (!response.ok) {
      throw new Error(`YouTube caption track fetch failed for videoId=${videoId}: ${response.status} ${response.statusText}`);
    }

    const timedText = await response.json() as YoutubeTimedTextResponse;
    const transcript = this.extractTimedTextTranscript(timedText);

    if (!transcript) {
      this.loggerService.info(`YouTube caption track response was empty for videoId=${videoId}`);
      return null;
    }

    this.loggerService.info(`Found YouTube caption track for videoId=${videoId}, length=${transcript.length}`);
    return transcript;
  }

  private extractTimedTextTranscript(timedText: YoutubeTimedTextResponse): string {
    return (timedText.events ?? [])
      .flatMap((event) => event.segs ?? [])
      .map((segment) => segment.utf8 ?? "")
      .filter((text) => text.trim())
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  private configureJavascriptEvaluator(platform: typeof Platform): void {
    platform.shim.eval = (data) => {
      if (!data?.output) {
        throw new Error("YouTube.js provided an empty decipher script.");
      }

      return runInNewContext(`(() => {\n${data.output}\n})()`, {
        URL,
        decodeURIComponent,
        encodeURIComponent,
      }, {
        timeout: youtubeConfig.getStore()?.getOptionalNumber('ai.youtube.decipherTimeoutMs') ?? 1_000,
        microtaskMode: 'afterEvaluate',
      });
    };
  }

  private extractSegmentText(segment: any): string {
    const snippet = segment?.snippet;

    if (!snippet) return "";

    if (typeof snippet.text === "string") {
      return snippet.text;
    }

    if (Array.isArray(snippet.runs)) {
      return snippet.runs
        .map((run: any) => run?.text ?? "")
        .join("")
        .trim();
    }

    return "";
  }
}
