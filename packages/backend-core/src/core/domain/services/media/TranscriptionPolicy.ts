import { SpeechRecognitionError } from "../../errors/SpeechRecognitionError.js";
import { TranscriptionContext, TranscriptionModelCapability, TranscriptionProviderCapability } from "../../models/speech/Transcription.js";

export function defaultLiveTranscriptionModel(providers: readonly TranscriptionProviderCapability[]): string | undefined {
  const models = providers.filter(provider => provider.configured).flatMap(provider => provider.models)
    .filter(model => model.modes.includes('live'));
  return models.find(model => model.id === 'openai/gpt-live-transcribe')?.id ?? models[0]?.id;
}

export function transcriptionRejection(message: string): SpeechRecognitionError {
  return new SpeechRecognitionError({ code: "speech_request_invalid", category: "rejection", message, retryable: false, statusCode: 400 });
}

export function resolveTranscriptionModel<T extends { id: string; providerModel: string }>(
  models: readonly T[], model: string | undefined, defaultModel: string,
): T {
  const selected = model ?? defaultModel;
  const match = models.find(entry => entry.id === selected || entry.providerModel === selected);
  if (!match) throw transcriptionRejection(`Unknown or conflicting transcription model: ${selected}`);
  return match;
}

export function validateTranscriptionContext(context: TranscriptionContext, model: TranscriptionModelCapability): void {
  for (const setting of ["prompt", "keywords", "languages", "mode", "diarization", "timestamps"] as const) {
    if (context[setting] !== undefined && !model.settings.includes(setting)) {
      throw transcriptionRejection(`${model.id} does not support ${setting}.`);
    }
  }
  if (context.prompt !== undefined && (typeof context.prompt !== "string" || context.prompt.length > 4096)) {
    throw transcriptionRejection("Prompt must be at most 4096 characters.");
  }
  validateHints(context.keywords, model.maxKeywords ?? 100, value => value.length <= 100 && !/[<>\r\n]/.test(value), "keywords");
  validateHints(context.languages, 10, value => model.languageHintFormat === 'bcp47' ? validLanguageTag(value) : /^[a-z]{2,3}(-[a-z]{2})?$/.test(value), "languages");
  validateTranscriptionMode(context, model);
  if (model.supportedLanguages && context.languages?.some(code => !model.supportedLanguages?.some(language => language.code === code))) {
    throw transcriptionRejection('Unsupported language hint for this transcription model.');
  }
  if (context.diarization && model.diarizationRequiresTimestamps && !context.timestamps) {
    throw transcriptionRejection('This provider currently requires word timestamps to return speaker labels. Enable timestamps with speaker labels.');
  }
  if (model.languageHintMode === "single" && (context.languages?.length ?? 0) > 1) {
    throw transcriptionRejection(`${model.id} accepts one language hint.`);
  }
}

function validLanguageTag(value: string): boolean {
  if (value.length > 35) return false;
  try { return Intl.getCanonicalLocales(value).length === 1; } catch { return false; }
}

function validateTranscriptionMode(context: TranscriptionContext, model: TranscriptionModelCapability): void {
  if (context.mode !== undefined && context.mode !== 'verbatim' && context.mode !== 'smart') throw transcriptionRejection('Unsupported transcription mode.');
  for (const setting of ['diarization', 'timestamps'] as const) {
    if (context[setting] !== undefined && typeof context[setting] !== 'boolean') throw transcriptionRejection(`Invalid ${setting}.`);
  }
  if (!context.diarization && !context.timestamps) return;
  if (context.mode === 'smart' && !model.annotationsWithSmart) throw transcriptionRejection('Smart transcription cannot include speaker labels or word timestamps.');
  if (context.keywords?.length && model.annotationExcludesKeywords) throw transcriptionRejection('Custom vocabulary cannot be combined with speaker labels or word timestamps.');
}

function validateHints(values: string[] | undefined, max: number, valid: (value: string) => boolean, name: string): void {
  if (values === undefined) return;
  if (!Array.isArray(values) || values.length > max || values.some(value => typeof value !== "string" || !value || !valid(value))) {
    throw transcriptionRejection(`Invalid ${name}.`);
  }
}
