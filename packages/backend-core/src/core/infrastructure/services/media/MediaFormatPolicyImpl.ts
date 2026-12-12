import { execFile } from "node:child_process";
import { promisify, TextDecoder } from "node:util";
import { fileTypeFromBuffer } from "file-type";
import { injectable } from "inversify";
import { InvalidMediaFormatError } from "../../../domain/errors/InvalidMediaFormatError.js";
import type { MediaType } from "../../../domain/models/media/Media.js";
import type {
  MediaFormatPolicy,
  ValidatedMediaFormat,
} from "../../../domain/ports/services/media/MediaFormatPolicy.js";

const FORMAT_BY_MIME = new Map<string, ValidatedMediaFormat & { type: MediaType }>([
  ["image/jpeg", { type: "image", mimeType: "image/jpeg", extension: "jpg" }],
  ["image/png", { type: "image", mimeType: "image/png", extension: "png" }],
  ["image/webp", { type: "image", mimeType: "image/webp", extension: "webp" }],
  ["image/gif", { type: "image", mimeType: "image/gif", extension: "gif" }],
  ["image/avif", { type: "image", mimeType: "image/avif", extension: "avif" }],
  ["audio/mpeg", { type: "audio", mimeType: "audio/mpeg", extension: "mp3" }],
  ["audio/wav", { type: "audio", mimeType: "audio/wav", extension: "wav" }],
  ["audio/x-wav", { type: "audio", mimeType: "audio/wav", extension: "wav" }],
  ["audio/ogg", { type: "audio", mimeType: "audio/ogg", extension: "ogg" }],
  ["audio/aac", { type: "audio", mimeType: "audio/aac", extension: "aac" }],
  ["audio/webm", { type: "audio", mimeType: "audio/webm", extension: "webm" }],
  ["audio/mp4", { type: "audio", mimeType: "audio/mp4", extension: "m4a" }],
  ["audio/x-m4a", { type: "audio", mimeType: "audio/mp4", extension: "m4a" }],
  ["video/mp4", { type: "video", mimeType: "video/mp4", extension: "mp4" }],
  ["video/webm", { type: "video", mimeType: "video/webm", extension: "webm" }],
  ["video/quicktime", { type: "video", mimeType: "video/quicktime", extension: "mov" }],
  ["application/pdf", { type: "document", mimeType: "application/pdf", extension: "pdf" }],
  ["text/plain", { type: "document", mimeType: "text/plain", extension: "txt" }],
  ["text/markdown", { type: "document", mimeType: "text/markdown", extension: "md" }],
]);

const ACTIVE_CONTENT_MIMES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/xml",
  "text/xml",
  "application/javascript",
  "text/javascript",
]);

@injectable()
export class MediaFormatPolicyImpl implements MediaFormatPolicy {
  async validate(type: MediaType, declaredMimeType: string, content: Buffer): Promise<ValidatedMediaFormat> {
    const declared = this.normalizeMimeType(declaredMimeType);
    if (ACTIVE_CONTENT_MIMES.has(declared) || content.length === 0) throw new InvalidMediaFormatError();

    const detected = await fileTypeFromBuffer(content);
    if (detected) {
      const detectedFormat = await this.detectedFormat(detected.mime, type, content);
      if (!detectedFormat || detectedFormat.type !== type) throw new InvalidMediaFormatError();
      const declaredFormat = FORMAT_BY_MIME.get(declared);
      if (declared !== "application/octet-stream"
        && (!declaredFormat || declaredFormat.type !== type || declaredFormat.mimeType !== detectedFormat.mimeType)) {
        throw new InvalidMediaFormatError("The supplied media type does not match its content");
      }
      return { mimeType: detectedFormat.mimeType, extension: detectedFormat.extension };
    }

    const declaredFormat = FORMAT_BY_MIME.get(declared);
    if (!declaredFormat || declaredFormat.type !== type || type !== "document") {
      throw new InvalidMediaFormatError();
    }
    this.assertSafeText(content);
    return { mimeType: declaredFormat.mimeType, extension: declaredFormat.extension };
  }

  private async detectedFormat(
    detectedMimeType: string,
    expectedType: MediaType,
    content: Buffer,
  ): Promise<(ValidatedMediaFormat & { type: MediaType }) | undefined> {
    const normalized = this.normalizeMimeType(detectedMimeType);
    // WebM and unbranded MP4 signatures do not distinguish audio-only recordings from video.
    if (expectedType === "audio" && (normalized === "video/webm" || normalized === "video/mp4")) {
      const webm = normalized === "video/webm";
      await this.assertAudioOnly(content, webm ? "webm" : "mov");
      return FORMAT_BY_MIME.get(webm ? "audio/webm" : "audio/mp4");
    }

    if (normalized === "application/ogg" && expectedType === "audio") {
      const prefix = content.subarray(0, 256);
      if (prefix.includes(Buffer.from("OpusHead")) || prefix.includes(Buffer.from([0x01, ...Buffer.from("vorbis")]))) {
        return { type: "audio", mimeType: "audio/ogg", extension: "ogg" };
      }
    }
    return FORMAT_BY_MIME.get(normalized);
  }

  private async assertAudioOnly(content: Buffer, format: "webm" | "mov"): Promise<void> {
    const probe = promisify(execFile)(process.env.FFPROBE_PATH || "ffprobe", [
      "-v", "error", "-protocol_whitelist", "pipe", "-f", format,
      "-show_entries", "stream=codec_type", "-of", "csv=p=0", "pipe:0",
    ], { timeout: 10_000, maxBuffer: 8_192, windowsHide: true });

    // ffprobe can finish reading metadata before the last chunk has been written.
    probe.child.stdin?.on("error", () => undefined).end(content);
    const { stdout } = await probe.catch((cause: unknown) => {
      throw new InvalidMediaFormatError("Could not verify this audio recording. Try WAV or MP3.", { cause });
    });

    if (!stdout.trim().split(/\s+/).every(track => track === "audio")) {
      throw new InvalidMediaFormatError("Attach a recording with only audio tracks.");
    }
  }

  private normalizeMimeType(value: string): string {
    return value.split(";")[0]?.trim().toLowerCase() ?? "";
  }

  private assertSafeText(content: Buffer): void {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(content);
    } catch (cause) {
      throw new InvalidMediaFormatError("The supplied document is not valid UTF-8 text", { cause });
    }
    const prefix = text.replace(/^\uFEFF/, "").trimStart().slice(0, 512).toLowerCase();
    if (/^(?:<!doctype\s+html|<html|<svg|<\?xml|<script\b)/.test(prefix)) {
      throw new InvalidMediaFormatError("Active document content is not supported");
    }
  }
}
