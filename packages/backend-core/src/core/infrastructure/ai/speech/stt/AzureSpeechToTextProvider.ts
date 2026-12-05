import { inject, injectable } from "inversify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ConfigService } from "@gaia-framework/config";
import { SpeechRecognitionError, SpeechRecognitionFailureCategory } from "../../../../domain/errors/SpeechRecognitionError.js";
import { SpeechToTextModelInfo } from "../../../../domain/models/speech/SpeechModelInfo.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { SpeechRecognitionOptions, SpeechToTextProvider } from "../../../../domain/ports/speech/SpeechToTextProvider.js";
import type { AudioProcessingService } from "../../../../domain/ports/services/media/AudioProcessingService.js";
import CoreTypes from "../../../di/types.js";
import { TranscriptionModelCapability, TranscriptionProviderCapability, TranscriptionResult } from '../../../../domain/models/speech/Transcription.js';
import { resolveTranscriptionModel, validateTranscriptionContext } from '../../../../domain/services/media/TranscriptionPolicy.js';

const AZURE_FAST_TRANSCRIPTION_API_VERSION = "2025-10-15";
const MAX_RESPONSE_BYTES = 1_048_576;
const AZURE_REGION_PATTERN = /^[a-z0-9-]{1,64}$/;

const AZURE_STT = "ai.speech.providers.azure.speechToText";
const DEFAULT_MODEL: SpeechToTextModelInfo = {
  id: "azure/speech-to-text",
  providerModel: "default",
  displayName: "Azure Speech to Text",
  provider: "azure",
  type: "speech_to_text",
};
const MAI_MODELS = [
  { id: "azure/mai-transcribe-2.5", providerModel: "MAI-Transcribe-2.5", configKey: "transcribe25", maxKeywords: 1000 },
  { id: "azure/mai-transcribe-2", providerModel: "MAI-Transcribe-2", configKey: "transcribe2", maxKeywords: 200 },
] as const;

interface SpeechResource {
  region: string;
  apiKey: string;
  resourceName?: string;
}

const timing = {
  offsetMilliseconds: z.number().nonnegative().optional(),
  durationMilliseconds: z.number().nonnegative().optional(),
};
const timedText = z.object({ text: z.string(), ...timing });
const AzureFastTranscriptionResponseSchema = z.object({
  combinedPhrases: z.array(z.object({ text: z.string() })).max(128),
});
const MaiTranscriptionResponseSchema = AzureFastTranscriptionResponseSchema.extend({
  phrases: z.array(timedText.extend({
    speaker: z.number().int().nonnegative().optional(),
    locale: z.string().optional(),
    words: z.array(timedText).optional(),
  })).optional(),
});

@injectable()
export class AzureSpeechToTextProvider implements SpeechToTextProvider {
  readonly id = "azure";

  private readonly enabled: boolean;
  private readonly defaultResource: SpeechResource;
  private readonly maiResources = new Map<string, SpeechResource>();
  private readonly requestTimeoutMs: number;
  private readonly maxInputBytes: number;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) configService: ConfigService,
    @inject(CoreTypes.AudioService) private readonly audioService: AudioProcessingService,
  ) {
    this.enabled = configService.getOptionalBoolean("ai.speech.providers.azure.speechToText.enabled") ?? false;
    this.defaultResource = {
      apiKey: configService.getOptionalString("ai.speech.providers.azure.apiKey")?.trim() ?? "",
      region: configService.getOptionalString("ai.speech.providers.azure.region")?.trim() ?? "",
      resourceName: configService.getOptionalString(AZURE_STT + ".resourceName"),
    };
    this.requestTimeoutMs = configService.getOptionalNumber(AZURE_STT + ".requestTimeoutMs") ?? 120_000;
    this.maxInputBytes = configService.getOptionalNumber("ai.speech.transcription.maxUploadBytes") ?? 26_214_400;
    for (const { configKey, providerModel } of MAI_MODELS) {
      const path = AZURE_STT + ".mai." + configKey;
      if (!configService.getOptionalBoolean(path + ".enabled")) continue;

      const resource = configService.getOptional<SpeechResource>(path + ".resource") ?? this.defaultResource;
      if (this.enabled && validResource(resource)) this.maiResources.set(providerModel, resource);
    }
  }

  getModels(): readonly SpeechToTextModelInfo[] {
    const { configured, models } = this.getTranscriptionCapabilities();
    if (!configured) return [];

    return models.map(({ id, providerModel, displayName }) => ({
      id, providerModel, displayName, provider: this.id, type: "speech_to_text",
    }));
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    const models: TranscriptionModelCapability[] = [{
      ...DEFAULT_MODEL, modes: ["file"], settings: [],
      formats: ["wav", "mp3", "ogg", "flac", "webm", "m4a", "mp4"], maxUploadBytes: this.maxInputBytes,
    }];

    for (const { id, providerModel, maxKeywords } of MAI_MODELS) {
      if (!this.maiResources.has(providerModel)) continue;

      models.push({
        id, providerModel, displayName: providerModel, modes: ["file"],
        settings: ["keywords", "languages", "mode", "diarization", "timestamps"],
        languageHintMode: "single", maxKeywords, annotationsWithSmart: true, timestampGranularity: "word",
        formats: ["wav", "mp3", "flac", "ogg"], maxUploadBytes: this.maxInputBytes,
      });
    }

    return { id: this.id, configured: this.enabled && validResource(this.defaultResource), access: "unverified", models };
  }

  async recognizeSpeech(
    audioBuffer: Buffer,
    model?: string,
    options: SpeechRecognitionOptions = {},
  ): Promise<string> {
    return (await this.transcribe(audioBuffer, model, options)).text;
  }

  async transcribe(audioBuffer: Buffer, model?: string, options: SpeechRecognitionOptions = {}): Promise<TranscriptionResult> {
    const catalog = this.getTranscriptionCapabilities();
    if (model !== undefined && !catalog.models.some(entry => entry.id === model || entry.providerModel === model)) {
      throw this.failure('speech_request_rejected', 'rejection', false, 422);
    }
    const capability = resolveTranscriptionModel(catalog.models, model, 'default');
    validateTranscriptionContext(options, capability);
    const mai = capability.providerModel !== "default";
    if (!catalog.configured) throw this.failure("speech_provider_not_configured", "configuration", false, 503);

    const resource = this.maiResources.get(capability.providerModel) ?? this.defaultResource;
    this.validateSize(audioBuffer);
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
      let audio = audioBuffer;
      let upload = options;
      if (mai && needsPcmConversion(options)) {
        if (!this.audioService.toTranscriptionWav) {
          throw this.failure("speech_provider_not_configured", "configuration", false, 503);
        }

        audio = await this.audioService.toTranscriptionWav(audio, signal);
        this.validateSize(audio);
        upload = { ...options, fileName: "recording.wav", mimeType: "audio/wav" };
      }

      const definition = mai ? maiDefinition(capability.providerModel, options) : undefined;
      const multipart = createAudioMultipart(audio, upload, definition);

      const response = await globalThis.fetch(endpoint(resource), {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": resource.apiKey,
          "Content-Type": `multipart/form-data; boundary=${multipart.boundary}`,
          "Content-Length": multipart.body.byteLength.toString(),
        },
        body: multipart.body,
        redirect: "error",
        signal,
      });

      if (!response.ok) {
        throw this.classifyHttpFailure(response.status);
      }

      return await this.parseResponse(response, mai ? options : undefined);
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

  private validateSize(audio: Buffer): void {
    if (audio.length === 0 || audio.length > this.maxInputBytes) {
      throw this.failure("speech_request_rejected", "rejection", false, 422);
    }
  }

  private async parseResponse(response: Response, mai?: SpeechRecognitionOptions): Promise<TranscriptionResult> {
    let payload: z.infer<typeof MaiTranscriptionResponseSchema>;
    try {
      const data = await readBoundedJson(response, mai?.timestamps ? 8 * MAX_RESPONSE_BYTES : MAX_RESPONSE_BYTES);
      payload = (mai ? MaiTranscriptionResponseSchema : AzureFastTranscriptionResponseSchema).parse(data);
    } catch (error) {
      if (error instanceof SpeechRecognitionError) throw error;
      throw this.failure("speech_provider_invalid_response", "invalid_response", true, 502, error);
    }

    const text = payload.combinedPhrases.map(phrase => phrase.text.trim()).filter(Boolean).join("\n");
    if (!text) throw this.failure("speech_no_match", "no_match", false, 422);
    if (!mai || !payload.phrases?.length) return { text };

    const phrases = payload.phrases.filter(phrase => phrase.text.trim());
    const locales = [...new Set(phrases.flatMap(phrase => phrase.locale ? [phrase.locale] : []))];
    const speakerFor = (speaker?: number) => mai.diarization && speaker !== undefined ? String(speaker + 1) : undefined;
    const segments = mai.diarization || mai.timestamps ? phrases.map((phrase, index) => ({
      id: String(index), text: phrase.text, speaker: speakerFor(phrase.speaker), ...times(phrase),
    })) : undefined;
    const words = mai.timestamps ? phrases.flatMap(phrase => (phrase.words ?? []).map(word => ({
      text: word.text, speaker: speakerFor(phrase.speaker), ...times(word),
    }))) : undefined;

    return { text, ...(segments?.length && { segments }), ...(words?.length && { words }),
      ...(locales.length && { languages: locales.map(code => ({ code })) }) };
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

function validResource(resource: SpeechResource): boolean {
  return !!resource.apiKey?.trim() && AZURE_REGION_PATTERN.test(resource.region)
    && (!resource.resourceName || /^[a-z0-9][a-z0-9-]{1,62}$/.test(resource.resourceName));
}

function endpoint(resource: SpeechResource): string {
  const hostname = resource.resourceName
    ? resource.resourceName + ".cognitiveservices.azure.com"
    : resource.region + ".api.cognitive.microsoft.com";

  return "https://" + hostname + "/speechtotext/transcriptions:transcribe?api-version=" + AZURE_FAST_TRANSCRIPTION_API_VERSION;
}

function needsPcmConversion(options: SpeechRecognitionOptions): boolean {
  const mime = options.mimeType?.split(";")[0].trim().toLowerCase();
  return mime === "audio/webm" || mime === "video/webm" || mime === "audio/mp4"
    || mime === "video/mp4" || mime === "audio/x-m4a" || /\.(webm|m4a|mp4)$/i.test(options.fileName ?? "");
}

function maiDefinition(model: string, options: SpeechRecognitionOptions) {
  return {
    enhancedMode: {
      enabled: true,
      model,
      modelOptions: {
        transcribeStyle: options.mode === "smart" ? "clean" : "verbatim",
        timestamps: options.timestamps ? "word" : options.diarization ? "segment" : "none",
      },
    },
    ...(options.languages?.length && { locales: options.languages }),
    ...(options.keywords?.length && { phraseList: { phrases: options.keywords } }),
    ...(options.diarization && { diarization: { enabled: true } }),
  };
}

function times(value: { offsetMilliseconds?: number; durationMilliseconds?: number }) {
  const { offsetMilliseconds: offset, durationMilliseconds: duration } = value;
  return offset === undefined ? {} : {
    startSeconds: offset / 1000,
    ...(duration !== undefined && { endSeconds: (offset + duration) / 1000 }),
  };
}

function createAudioMultipart(
  audioBuffer: Buffer,
  options: SpeechRecognitionOptions,
  definition?: ReturnType<typeof maiDefinition>,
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
  const settings = definition === undefined ? "" :
    "\r\n--" + boundary + '\r\nContent-Disposition: form-data; name="definition"\r\n\r\n' + JSON.stringify(definition);
  const suffix = Buffer.from(settings + `\r\n--${boundary}--\r\n`, "utf8");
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

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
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
      if (byteLength > maxBytes) {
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
