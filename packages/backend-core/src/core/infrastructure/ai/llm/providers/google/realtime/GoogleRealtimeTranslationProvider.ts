import { EventEmitter } from 'node:events';
import { ConfigService } from '@gaia-framework/config';
import type { LiveServerContent, Transcription } from '@google/genai';
import { inject, injectable, injectFromBase } from 'inversify';
import type WebSocket from 'ws';
import type { RealtimeTranslationSessionConfig } from '../../../../../../domain/models/speech/RealtimeTranslationSessionConfig.js';
import type { RealtimeTranslationProvider } from '../../../../../../domain/ports/speech/RealtimeTranslationProvider.js';
import { AppError } from '../../../../../../../shared/types/errorTypes.js';
import type { WebSocketErrorPayload, WebSocketResponsePayload } from '../../../../../../../shared/types/WebSocketEventPayload.js';
import CoreTypes from '../../../../../di/types.js';
import { googleLiveAudioFrame, googleLiveModel, openGoogleLiveSocket } from './GoogleLiveSocket.js';
import { GoogleRealtimeSession } from './GoogleRealtimeSession.js';

import { googleSpeechConnection } from '../../../../speech/GoogleSpeechConnection.js';
// Supported target codes from Google's Live Translation language table.
const LANGUAGE_CODES = [
  'af', 'ak', 'sq', 'am', 'ar', 'hy', 'az', 'eu', 'be', 'bn', 'bg', 'my', 'ca', 'zh-Hans', 'zh-Hant',
  'hr', 'cs', 'da', 'nl', 'en', 'et', 'fil', 'fi', 'fr', 'gl', 'ka', 'de', 'el', 'gu', 'ha', 'he',
  'hi', 'hu', 'is', 'id', 'it', 'ja', 'jv', 'kn', 'kk', 'km', 'rw', 'ko', 'lo', 'lv', 'lt', 'mk',
  'ms', 'ml', 'mr', 'mn', 'ne', 'no', 'nb', 'fa', 'pl', 'pt-BR', 'pt-PT', 'pa', 'ro', 'ru', 'sr',
  'sd', 'si', 'sk', 'sl', 'es', 'su', 'sw', 'sv', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'uz', 'vi', 'zu',
];
const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });
const languages = LANGUAGE_CODES.map(code => ({ code, label: languageNames.of(code) ?? code }));

@injectable()
export class GoogleRealtimeTranslationProvider extends EventEmitter implements RealtimeTranslationProvider {
  readonly id: 'google' | 'vertex' = 'google';
  protected readonly model = { id: 'gemini-4-live-translate', label: 'Gemini 4 Live Translate' };
  private readonly sessions = new Map<string, GoogleRealtimeSession>();

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {
    super();
  }

  capability() {
    return {
      id: this.id,
      configured: !!googleSpeechConnection(this.config, this.id, 'translation'),
      models: [this.model],
      targetLanguages: languages,
      supportsNoiseReduction: false,
    };
  }

  listSupportedTranslationLanguages() {
    return languages;
  }

  onResponse(listener: (payload: WebSocketResponsePayload) => void): void {
    this.on('response', listener);
  }

  onError(listener: (payload: WebSocketErrorPayload) => void): void {
    this.on('error', listener);
  }

  async openTranslationConnectionIfNotExists(connectionId: string, config: RealtimeTranslationSessionConfig): Promise<WebSocket> {
    const connection = this.id === 'vertex' ? googleSpeechConnection(this.config, this.id, 'translation') : undefined;
    if (this.id === 'vertex' && !connection) throw new AppError(503, 'Vertex speech is not configured.');

    const model = config.model?.trim() || this.model.id;
    if (model !== this.model.id) throw new AppError(400, 'Unsupported Google realtime translation model.');
    if (!LANGUAGE_CODES.includes(config.targetLanguage)) throw new AppError(400, 'Unsupported Google translation target language.');
    if (config.noiseReductionEnabled) throw new AppError(400, 'Google Live Translate manages noise reduction automatically.');
    if (config.sourceLanguage && config.sourceLanguage !== 'auto') {
      throw new AppError(400, 'Google Live Translate detects the input language automatically.');
    }

    const existing = this.sessions.get(connectionId);
    if (existing) return existing.opened;

    const session = new GoogleRealtimeSession({
      setup: {
        model: googleLiveModel(model, connection),
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        generationConfig: {
          responseModalities: ['AUDIO'],
          translationConfig: { targetLanguageCode: config.targetLanguage },
        },
      },
    }, () => this.createSocket(), {
      event: event => {
        if (event.serverContent) this.forwardContent(connectionId, event.serverContent);
      },
      failed: code => {
        this.sessions.delete(connectionId);
        this.emit('error', { connectionId, error: { code, message: 'Google translation connection closed. Start a new session.' } });
      },
    });

    this.sessions.set(connectionId, session);
    session.start();
    return session.opened;
  }

  protected createSocket(): WebSocket {
    return openGoogleLiveSocket(this.config, this.id, 'translation');
  }

  async sendTranslationAudio(audio: Uint8Array, connectionId: string): Promise<void> {
    const session = this.sessions.get(connectionId);
    if (!session) throw new AppError(409, 'Configure the Google translation session before streaming audio.');

    session.send(googleLiveAudioFrame(audio));
  }

  closeConnection(connectionId: string): void {
    this.sessions.get(connectionId)?.close();
    this.sessions.delete(connectionId);
  }

  private forwardContent(connectionId: string, content: LiveServerContent): void {
    this.forwardTranscript(connectionId, 'input', content.inputTranscription);
    this.forwardTranscript(connectionId, 'output', content.outputTranscription);

    for (const { inlineData } of content.modelTurn?.parts ?? []) {
      if (inlineData?.data && inlineData.mimeType?.startsWith('audio/pcm')) {
        this.emit('response', { connectionId, data: { type: 'realtime.translation.output_audio.delta', delta: inlineData.data } });
      }
    }

    if (content.turnComplete) {
      this.emit('response', { connectionId, data: { type: 'realtime.translation.output_audio.done' } });
    }
  }

  private forwardTranscript(connectionId: string, direction: 'input' | 'output', transcript?: Transcription): void {
    if (!transcript) return;

    const type = `realtime.translation.${direction}_transcript`;
    if (transcript.text) {
      this.emit('response', { connectionId, data: { type: `${type}.delta`, delta: transcript.text, languageCode: transcript.languageCode } });
    }

    if (transcript.finished) {
      this.emit('response', { connectionId, data: { type: `${type}.done` } });
    }
  }
}

@injectable()
@injectFromBase()
export class VertexRealtimeTranslationProvider extends GoogleRealtimeTranslationProvider {
  override readonly id = 'vertex' as const;
  protected override readonly model = { id: 'gemini-3.5-live-translate-preview', label: 'Gemini 3.5 Live Translate (preview)' };
}
