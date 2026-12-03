import { Readable } from "node:stream";
import { createConfigService } from "../src/config/config.js";

import { LoggerService } from "../src/core/domain/ports/services/LoggerService.js";
import { YoutubeJsMediaService } from "../src/core/infrastructure/services/youtube/YoutubeJsMediaService.js";

const SMOKE_VIDEO_URL = process.env.GAIA_YOUTUBE_SMOKE_URL ?? "https://www.youtube.com/watch?v=jNQXAC9IVRw";

const loggerService: LoggerService = {
  info: (message: unknown) => console.info(message),
  warn: (message: unknown) => console.warn(message),
  error: (message: unknown) => console.error(message),
  debug: (message: unknown) => console.debug(message),
};

const service = new YoutubeJsMediaService(loggerService, createConfigService({
  database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
  cache: { redis: { enabled: false } },
  runtime: { deploymentMode: 'standalone', processRole: 'combined' },
}));

(service as any).youtubeClientPromise = Promise.resolve({
  getStreamingData: async () => {
    throw new Error("Forced YouTube.js failure for yt-dlp smoke test.");
  },
});

try {
  const audioStream = await service.downloadAudioStream(SMOKE_VIDEO_URL);
  const firstChunk = await readFirstChunk(audioStream);

  if (firstChunk.length === 0) {
    throw new Error("yt-dlp produced an empty first audio chunk.");
  }

  console.info(`yt-dlp fallback smoke passed. Received ${firstChunk.length} audio bytes from ${SMOKE_VIDEO_URL}.`);
} catch (error) {
  console.error("yt-dlp fallback smoke failed.");
  console.error(error);
  process.exitCode = 1;
}

async function readFirstChunk(stream: NodeJS.ReadableStream): Promise<Buffer> {
  try {
    for await (const chunk of stream) {
      return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }

    throw new Error("yt-dlp stream ended before producing audio bytes.");
  } finally {
    if (stream instanceof Readable && !stream.destroyed) {
      stream.destroy();
    }
  }
}
