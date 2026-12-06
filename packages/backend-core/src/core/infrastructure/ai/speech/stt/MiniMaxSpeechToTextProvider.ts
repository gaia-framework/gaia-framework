import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import type { AudioProcessingService } from '../../../../domain/ports/services/media/AudioProcessingService.js';
import type {
  SpeechRecognitionOptions,
  SpeechToTextProvider,
} from '../../../../domain/ports/speech/SpeechToTextProvider.js';
import type { SpeechToTextModelInfo } from '../../../../domain/models/speech/SpeechModelInfo.js';
import type {
  TranscriptionEvent,
  TranscriptionModelCapability,
  TranscriptionProviderCapability,
} from '../../../../domain/models/speech/Transcription.js';
import {
  resolveTranscriptionModel,
  transcriptionRejection,
  validateTranscriptionContext,
} from '../../../../domain/services/media/TranscriptionPolicy.js';
import { miniMaxSpeechKey, miniMaxSpeechUrl } from '../MiniMaxSpeechHttp.js';
import {
  boundedResponseText,
  normalizeTranscriptionFailure,
  parseTranscriptionResult,
  transcriptionFailure,
  transcriptionFile,
  transcriptionSignal,
  transcriptionSseData,
} from './TranscriptionHttp.js';

const languageCodes = [
  'zh',
  'yue',
  'ja',
  'ko',
  'th',
  'vi',
  'id',
  'ms',
  'fil',
  'en',
  'fr',
  'de',
  'es',
  'it',
  'pt',
  'pl',
  'ru',
  'uk',
  'ar',
  'tr',
];
const languages = new Intl.DisplayNames(['en'], { type: 'language' });
const maxUploadBytes = 50_000_000;
const model: SpeechToTextModelInfo & TranscriptionModelCapability = {
  id: 'minimax/asr-1.0',
  providerModel: 'asr-1.0',
  displayName: 'MiniMax ASR 1.0',
  provider: 'minimax',
  type: 'speech_to_text',
  modes: ['file', 'file-stream'],
  settings: ['languages', 'diarization', 'timestamps'],
  languageHintMode: 'single',
  supportedLanguages: languageCodes.map((code) => ({ code, name: languages.of(code) ?? code })),
  timestampGranularity: 'turn',
  annotationsRequireCompletedFile: true,
  maxAudioSeconds: 500,
  maxUploadBytes,
  formats: ['wav', 'aiff', 'flac', 'm4a', 'mp3', 'aac', 'opus', 'ogg', 'webm'],
};
const annotations = z.object({
  segments: z.array(
    z
      .object({
        id: z.number().int().nonnegative(),
        text: z.string(),
        speaker: z.string(),
        start: z.number().nonnegative(),
        end: z.number().nonnegative(),
      })
      .refine((segment) => segment.end >= segment.start),
  ),
});
const eventSchema = z.object({ delta: z.string(), finish: z.boolean() });

@injectable()
export class MiniMaxSpeechToTextProvider implements SpeechToTextProvider {
  readonly id = 'minimax';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.AudioService) private readonly audioService: AudioProcessingService,
  ) {}

  getModels() {
    return miniMaxSpeechKey(this.config) ? [model] : [];
  }

  getTranscriptionCapabilities(): TranscriptionProviderCapability {
    return {
      id: this.id,
      configured: !!miniMaxSpeechKey(this.config),
      access: 'unverified',
      models: [{ ...model }],
    };
  }

  async recognizeSpeech(audio: Buffer, selected?: string, options?: SpeechRecognitionOptions) {
    return (await this.transcribe(audio, selected, options)).text;
  }

  async transcribe(audio: Buffer, selected?: string, options: SpeechRecognitionOptions = {}) {
    const signal = transcriptionSignal(options);
    try {
      const response = await this.request(audio, selected, options, signal, false);
      let body = '';
      for await (const chunk of boundedResponseText(response)) {
        body += chunk;
      }

      const json: unknown = JSON.parse(body);
      const result = parseTranscriptionResult(json);
      if (options.diarization || options.timestamps) {
        const annotated = annotations.safeParse(json);
        if (!annotated.success) {
          throw transcriptionFailure(502);
        }

        result.segments = annotated.data.segments.map((segment) => ({
          id: String(segment.id),
          text: segment.text,
          ...(options.diarization && { speaker: segment.speaker }),
          ...(options.timestamps && { startSeconds: segment.start, endSeconds: segment.end }),
        }));
      }

      return result;
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw transcriptionFailure(502);
      }

      throw normalizeTranscriptionFailure(error, signal);
    }
  }

  async *streamTranscription(
    audio: Buffer,
    selected?: string,
    options: SpeechRecognitionOptions = {},
  ): AsyncIterable<TranscriptionEvent> {
    if (options.diarization || options.timestamps) {
      throw transcriptionRejection(
        'MiniMax speaker labels and timestamps require completed file output.',
      );
    }

    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, transcriptionSignal(options)]);
    try {
      const response = await this.request(audio, selected, options, signal, true);
      let text = '';
      for await (const event of transcriptionSseData(response, true)) {
        const parsed = eventSchema.safeParse(event);
        if (!parsed.success) {
          throw transcriptionFailure(502);
        }

        const { delta, finish } = parsed.data;
        if (delta) {
          text += delta;
          yield { type: 'transcript.delta', delta };
        }

        if (finish) {
          yield { type: 'transcript.completed', result: { text } };

          return;
        }
      }

      throw transcriptionFailure(502);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw transcriptionFailure(502);
      }

      throw normalizeTranscriptionFailure(error, signal);
    } finally {
      controller.abort();
    }
  }

  private async request(
    audio: Buffer,
    selected: string | undefined,
    options: SpeechRecognitionOptions,
    signal: AbortSignal,
    stream: boolean,
  ) {
    const key = miniMaxSpeechKey(this.config);
    if (!key) {
      throw transcriptionFailure(503);
    }

    validateTranscriptionContext(
      options,
      resolveTranscriptionModel([model], selected, model.providerModel),
    );
    const limit = Math.min(
      maxUploadBytes,
      this.config.getOptionalNumber('ai.speech.transcription.maxUploadBytes') ?? 26_214_400,
    );
    if (!audio.length || audio.length > limit) {
      throw transcriptionRejection('Audio exceeds the MiniMax upload limit or is empty.');
    }

    const body = new FormData();
    body.set('file', await this.uploadFile(audio, options, signal));
    body.set('model', model.providerModel);
    body.set(
      'response_format',
      options.diarization || options.timestamps ? 'verbose_json' : 'json',
    );

    if (stream) {
      body.set('stream', 'true');
    }

    const response = await fetch(miniMaxSpeechUrl(this.config, 'speech_to_text'), {
      method: 'POST',
      body,
      signal,
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + key,
        ...(options.languages?.[0] && { language: options.languages[0] }),
      },
    });
    if (
      !response.ok ||
      (stream && !response.headers.get('content-type')?.includes('text/event-stream'))
    ) {
      await response.body?.cancel();
      throw transcriptionFailure(response.ok ? 502 : response.status);
    }

    return response;
  }

  private async uploadFile(audio: Buffer, options: SpeechRecognitionOptions, signal: AbortSignal) {
    if (!audio.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) {
      return transcriptionFile(audio, options);
    }

    // Chromium records Opus inside WebM. MiniMax requires a supported audio container.
    if (!this.audioService.toTranscriptionWav) {
      throw transcriptionFailure(503);
    }

    const wav = await this.audioService.toTranscriptionWav(audio, signal);
    if (wav.length > maxUploadBytes) {
      throw transcriptionRejection('Converted audio exceeds the MiniMax upload limit.');
    }

    return new File([new Uint8Array(wav)], 'recording.wav', { type: 'audio/wav' });
  }
}
