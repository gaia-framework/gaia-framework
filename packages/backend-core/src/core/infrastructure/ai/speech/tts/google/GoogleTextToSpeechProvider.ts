import { Worker } from 'node:worker_threads';
import { inject, injectable, injectFromBase } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import type { TextToSpeechProvider } from '../../../../../domain/ports/speech/TextToSpeechProvider.js';
import type {
  SpeechSynthesisOptions,
  SpeechSynthesisResult,
} from '../../../../../domain/models/speech/SpeechSynthesis.js';
import {
  SpeechSynthesisError,
  type SpeechSynthesisFailure,
} from '../../../../../domain/errors/SpeechSynthesisError.js';
import CoreTypes from '../../../../di/types.js';
import { googleSpeechConnection } from '../../GoogleSpeechConnection.js';
import type { GoogleGenAiConnection } from '../../../google/GoogleGenAiConnection.js';
import { googleTtsModels, googleTtsRequest, googleTtsVoices } from './GoogleTtsProtocol.js';

@injectable()
export class GoogleTextToSpeechProvider implements TextToSpeechProvider {
  readonly id: 'google' | 'vertex' = 'google';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  private isConfigured(): boolean {
    return !!googleSpeechConnection(this.config, this.id);
  }

  getModels() {
    return this.isConfigured() ? googleTtsModels.map(model => ({
      ...model, provider: this.id, id: `${this.id}/${model.providerModel}`,
    })) : [];
  }

  async listVoices() {
    return {
      name: this.id,
      voices: this.isConfigured()
        ? googleTtsVoices.map((name) => ({
            id: name,
            name,
            gender: 'Unknown',
            language: 'Multilingual',
            metadata: { multilingual: true },
          }))
        : [],
    };
  }

  async synthesizeSpeech(
    text: string,
    voice?: string,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<Buffer> {
    return (await this.synthesizeSpeechResult(text, voice, model, instructions, options)).audio;
  }

  async synthesizeSpeechResult(
    text: string,
    voice?: string,
    model?: string,
    instructions?: string,
    options?: SpeechSynthesisOptions,
  ): Promise<SpeechSynthesisResult> {
    const request = googleTtsRequest(text, voice, model, instructions, this.id);
    const connection = googleSpeechConnection(this.config, this.id);
    if (!connection) throw new SpeechSynthesisError('configuration');

    const timeout = AbortSignal.timeout(120_000);
    const signal = options?.abortSignal ? AbortSignal.any([options.abortSignal, timeout]) : timeout;
    const audio = await runGoogleTtsWorker(connection, request, signal);

    return { audio, mimeType: 'audio/wav', extension: 'wav' };
  }
}

@injectable()
@injectFromBase()
export class VertexTextToSpeechProvider extends GoogleTextToSpeechProvider {
  override readonly id = 'vertex' as const;
}

function runGoogleTtsWorker(
  connection: GoogleGenAiConnection,
  request: ReturnType<typeof googleTtsRequest>,
  signal: AbortSignal,
): Promise<Buffer> {
  if (signal.aborted) return Promise.reject(new SpeechSynthesisError('cancelled'));

  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const worker = new Worker(new URL(`./GoogleTtsWorker.${extension}`, import.meta.url), {
    workerData: { connection, request },
  });

  return new Promise<Buffer>((resolve, reject) => {
    let settled = false;

    const finish = (error?: SpeechSynthesisError, audio?: Buffer) => {
      if (settled) return;
      settled = true;

      signal.removeEventListener('abort', abort);
      void worker.terminate();
      if (error) reject(error);
      else resolve(audio!);
    };

    const abort = () =>
      finish(
        new SpeechSynthesisError(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled'),
      );

    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (value: { category?: SpeechSynthesisFailure; audio?: Uint8Array }) => {
      if (signal.aborted) {
        abort();
        return;
      }

      if (value.category) {
        finish(new SpeechSynthesisError(value.category));
        return;
      }

      if (!value.audio) {
        finish(new SpeechSynthesisError('invalid_output'));
        return;
      }

      finish(undefined, Buffer.from(value.audio));
    });

    worker.once('error', () => finish(new SpeechSynthesisError('transport')));
    worker.once('exit', () => finish(new SpeechSynthesisError('transport')));
    if (signal.aborted) abort();
  });
}
