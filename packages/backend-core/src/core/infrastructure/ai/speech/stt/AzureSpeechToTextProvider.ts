import { inject, injectable } from "inversify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ConfigService } from "@gaia-framework/config";
import { SpeechRecognitionError, SpeechRecognitionFailureCategory } from "../../../../domain/errors/SpeechRecognitionError.js";
import { SpeechToTextModelInfo } from "../../../../domain/models/speech/SpeechModelInfo.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { SpeechRecognitionOptions, SpeechToTextProvider } from "../../../../domain/ports/speech/SpeechToTextProvider.js";
import CoreTypes from "../../../di/types.js";
import { TranscriptionProviderCapability, TranscriptionResult } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';

const AZURE_FAST_TRANSCRIPTION_API_VERSION = "2025-10-15";
const MAX_RESPONSE_BYTES = 1_048_576;
const AZURE_REGION_PATTERN = /^[a-z0-9-]{1,64}$/;

const AZURE_SPEECH_TO_TEXT_MODELS = [
  {
    id: "azure/speech-to-text",
    providerModel: "default",
    displayName: "Azure Speech to Text",
    provider: "azure",
    type: "speech_to_text",
  },
] as const satisfies readonly SpeechToTextModelInfo[];

const AzureFastTranscriptionResponseSchema = z.object({
  combinedPhrases: z.array(z.object({
    text: z.string(),
  }).passthrough()).max(128),
}).passthrough();

@injectable()
export class AzureSpeechToTextProvider implements SpeechToTextProvider {
  readonly id = "azure";

  private readonly enabled: boolean;
  private readonly apiKey: string;
  private readonly region: string;
  private readonly requestTimeoutMs: number;
  private readonly maxInputBytes: number;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) configService: ConfigService,
  ) {
    this.enabled = configService.getOptionalBoolean("ai.speech.providers.azure.speechToText.enabled") ?? false;
    this.apiKey = configService.getOptionalString("ai.speech.providers.azure.apiKey")?.trim() ?? "";
    this.region = configService.getOptionalString("ai.speech.providers.azure.region")?.trim() ?? "";
    this.requestTimeoutMs = configService.getOptionalNumber("ai.speech.providers.azure.speechToText.requestTimeoutMs") ?? 120_000;
    this.maxInputBytes = configService.getOptionalNumber("ai.speech.transcription.maxUploadBytes") ?? 26_214_400;
  }

  getModels(): readonly SpeechToTextModelInfo[] {
    return this.isConfigured() ? AZURE_SPEECH_TO_TEXT_MODELS : [];
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return { id: this.id, configured: this.isConfigured(), access: 'unverified', models: AZURE_SPEECH_TO_TEXT_MODELS.map(model => ({ ...model, modes: ['file'], settings: [], formats: ['wav', 'mp3', 'ogg', 'flac', 'webm', 'm4a', 'mp4'], maxUploadBytes: this.maxInputBytes })) };
  }

  async transcribe(audio: Buffer, model?: string, options: SpeechRecognitionOptions = {}): Promise<TranscriptionResult> {
    return { text: await this.recognizeSpeech(audio, model, options) };
  }

  async recognizeSpeech(
    audioBuffer: Buffer,
    model?: string,
    options: SpeechRecognitionOptions = {},
  ): Promise<string> {
    if (model !== undefined && model !== 'default' && model !== 'azure/speech-to-text') {
      throw this.failure('speech_request_rejected', 'rejection', false, 422);
    }
    const capability = resolveTranscriptionModel(this.getTranscriptionCapabilities().models, model, 'default');
    validateTranscriptionContext(options, capability);
    this.validateRequest(audioBuffer, capability.providerModel);
    if (options.abortSignal?.aborted) {
      throw this.failure("speech_recognition_cancelled", "cancelled", false, 408);
    }

    const timeoutController = new AbortController();
    const timeout = setTimeout(
      () => timeoutController.abort("azure_speech_request_timeout"),
      this.requestTimeoutMs,
    );
    timeout.unref?.();
    const signal = options.abortSignal
      ? AbortSignal.any([options.abortSignal, timeoutController.signal])
      : timeoutController.signal;

    try {
      const multipart = createAudioMultipart(audioBuffer, options);
      const response = await globalThis.fetch(this.endpoint(), {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": this.apiKey,
          "Content-Type": `multipart/form-data; boundary=${multipart.boundary}`,
          "Content-Length": multipart.body.byteLength.toString(),
        },
        body: multipart.body,
        signal,
      });

      if (!response.ok) {
        throw this.classifyHttpFailure(response.status);
      }

      return await this.parseResponse(response);
    } catch (error) {
      if (options.abortSignal?.aborted) {
        throw this.failure("speech_recognition_cancelled", "cancelled", false, 408, error);
      }
      if (timeoutController.signal.aborted) {
        throw this.failure("speech_recognition_timeout", "timeout", true, 504, error);
      }
      if (error instanceof SpeechRecognitionError) {
        throw error;
      }
      throw this.failure("speech_provider_transport_error", "transport", true, 503, error);
    } finally {
      clearTimeout(timeout);
    }
  }

  private validateRequest(audioBuffer: Buffer, model?: string): void {
    if (!this.isConfigured()) {
      throw this.failure("speech_provider_not_configured", "configuration", false, 503);
    }
    if (model !== undefined && model !== "default") {
      throw this.failure("speech_request_rejected", "rejection", false, 422);
    }
    if (audioBuffer.length === 0 || audioBuffer.length > this.maxInputBytes) {
      throw this.failure("speech_request_rejected", "rejection", false, 422);
    }
  }

  private isConfigured(): boolean {
    return this.enabled
      && this.apiKey.length > 0
      && AZURE_REGION_PATTERN.test(this.region);
  }

  private endpoint(): string {
    return `https://${this.region}.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=${AZURE_FAST_TRANSCRIPTION_API_VERSION}`;
  }

  private async parseResponse(response: Response): Promise<string> {
    let payload: z.infer<typeof AzureFastTranscriptionResponseSchema>;
    try {
      payload = AzureFastTranscriptionResponseSchema.parse(await readBoundedJson(response));
    } catch (error) {
      if (error instanceof SpeechRecognitionError) {
        throw error;
      }
      throw this.failure("speech_provider_invalid_response", "invalid_response", true, 502, error);
    }

    const transcript = payload.combinedPhrases
      .map(phrase => phrase.text.trim())
      .filter(Boolean)
      .join("\n");
    if (!transcript) {
      throw this.failure("speech_no_match", "no_match", false, 422);
    }
    return transcript;
  }

  private classifyHttpFailure(status: number): SpeechRecognitionError {
    if (status === 401 || status === 403) {
      return this.failure("speech_provider_authentication_failed", "authentication", false, 502);
    }
    if (status === 429) {
      return this.failure("speech_provider_rate_limited", "rate_limit", true, 429);
    }
    if (status >= 500) {
      return this.failure("speech_provider_unavailable", "provider_unavailable", true, 503);
    }
    return this.failure("speech_request_rejected", "rejection", false, 422);
  }

  private failure(
    code: string,
    category: SpeechRecognitionFailureCategory,
    retryable: boolean,
    statusCode: number,
    cause?: unknown,
  ): SpeechRecognitionError {
    this.loggerService.warn("Azure speech transcription failed", {
      code,
      category,
      retryable,
    });
    return new SpeechRecognitionError({
      code,
      category,
      retryable,
      statusCode,
      message: messageForCategory(category),
    }, { cause });
  }
}

function createAudioMultipart(
  audioBuffer: Buffer,
  options: SpeechRecognitionOptions,
): { boundary: string; body: Buffer } {
  const mimeType = normalizeMimeType(options.mimeType);
  const fileName = normalizeFileName(options.fileName, mimeType);
  const boundary = `gaia-speech-${randomBytes(18).toString("hex")}`;
  const prefix = Buffer.from(
    `--${boundary}\r\n`
      + `Content-Disposition: form-data; name="audio"; filename="${fileName}"\r\n`
      + `Content-Type: ${mimeType}\r\n\r\n`,
    "utf8",
  );
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    boundary,
    body: Buffer.concat([prefix, audioBuffer, suffix]),
  };
}

function normalizeMimeType(value: string | undefined): string {
  const normalized = value?.trim().toLowerCase() ?? "";
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(normalized)
    ? normalized
    : "application/octet-stream";
}

function normalizeFileName(value: string | undefined, mimeType: string): string {
  const basename = value?.split(/[\\/]/).pop()?.trim() ?? "";
  const safeName = basename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  if (safeName && safeName !== "." && safeName !== "..") {
    return safeName;
  }
  return `audio.${extensionForMimeType(mimeType)}`;
}

function extensionForMimeType(mimeType: string): string {
  switch (mimeType) {
    case "audio/mpeg": return "mp3";
    case "audio/ogg": return "ogg";
    case "audio/flac": return "flac";
    case "audio/mp4": return "m4a";
    case "audio/webm": return "webm";
    default: return "wav";
  }
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    throw invalidResponse();
  }
  if (!response.body) {
    throw invalidResponse();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw invalidResponse();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw invalidResponse(error);
  }
}

function invalidResponse(cause?: unknown): SpeechRecognitionError {
  return new SpeechRecognitionError({
    code: "speech_provider_invalid_response",
    category: "invalid_response",
    message: messageForCategory("invalid_response"),
    retryable: true,
    statusCode: 502,
  }, { cause });
}

function messageForCategory(category: SpeechRecognitionFailureCategory): string {
  switch (category) {
    case "configuration": return "The selected speech provider is not configured.";
    case "authentication": return "The speech provider could not authenticate the request.";
    case "rate_limit": return "Speech transcription is temporarily rate limited.";
    case "rejection": return "The speech provider rejected the audio request.";
    case "no_match": return "No speech could be recognized in the audio.";
    case "timeout": return "Speech transcription timed out.";
    case "cancelled": return "Speech transcription was cancelled.";
    case "invalid_response": return "The speech provider returned an invalid response.";
    default: return "Speech transcription is temporarily unavailable.";
  }
}
