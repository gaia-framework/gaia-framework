import { setTimeout as delay } from 'node:timers/promises';
import type { GoogleGenAI } from '@google/genai';
import { DEFAULT_AUDIO_DURATION, DEFAULT_AUDIO_UPLOAD_BYTES, UPLOAD_PART_BYTES } from '../../../../domain/models/media/VideoUpload.js';
import {
  MusicGenerationFailure,
  type GeneratedMusic,
  type GenerateMusicParams,
  type MusicGenerationModelInfo,
  type MusicGenerationProvider,
} from '../../../../domain/ports/ai/music/MusicGenerationProvider.js';
import { createGoogleGenAiClient } from '../../google/GoogleGenAiConnection.js';

const MODEL = 'lyria-4';
const TIMEOUT = 300_000;
const MAX_OUTPUT = 64 * 1024 ** 2;

export class GoogleMusicGenerationProvider implements MusicGenerationProvider {
  readonly id = 'google';
  private readonly client: GoogleGenAI;

  constructor(
    apiKey: string,
    private readonly uploadLimit = DEFAULT_AUDIO_UPLOAD_BYTES,
    private readonly durationLimit = DEFAULT_AUDIO_DURATION,
    client?: GoogleGenAI,
  ) {
    this.client = client ?? createGoogleGenAiClient({ kind: 'developer', apiKey }, {
      httpOptions: { apiVersion: 'v1beta', timeout: TIMEOUT },
    });
  }

  getModels(): MusicGenerationModelInfo[] {
    return [{
      id: `${this.id}/${MODEL}`, provider: this.id, providerModel: MODEL,
      displayName: 'Lyria 4', type: 'music',
      capabilities: {
        formats: ['mp3', 'wav'],
        audioReference: this.durationLimit >= 3,
        editing: true,
        minReferenceSeconds: 3,
        maxReferenceSeconds: Math.min(this.durationLimit, 307),
        maxReferenceBytes: Math.min(this.uploadLimit, MAX_OUTPUT),
        uploadPartBytes: UPLOAD_PART_BYTES,
      },
    }];
  }

  async generateMusic(params: GenerateMusicParams): Promise<GeneratedMusic> {
    const { prompt, signal, reference, continuation } = params;
    signal.throwIfAborted();
    let uploaded: string | undefined;
    let submitted = false;
    try {
      const text = { type: 'text' as const, text: prompt };
      const audio = reference && { type: 'audio' as const, mime_type: reference.mimeType };
      let input;
      if (reference && audio) {
        // Keep the base64 JSON request below the inline payload limit.
        if (reference.bytes.length > 12 * 1024 ** 2) {
          let file = await this.client.files.upload({
            file: new Blob([Uint8Array.from(reference.bytes)], { type: reference.mimeType }),
            config: { mimeType: reference.mimeType, abortSignal: signal },
          });
          uploaded = file.name;
          if (!uploaded) throw new Error('Missing uploaded audio');
          while (file.state === 'PROCESSING') {
            await delay(2_000, undefined, { signal });
            file = await this.client.files.get({ name: uploaded, config: { abortSignal: signal } });
          }
          if (!file.uri || file.state !== 'ACTIVE') throw new Error('Audio upload failed');
          input = [text, { ...audio, uri: file.uri }];
        } else {
          input = [text, { ...audio, data: Buffer.from(reference.bytes).toString('base64') }];
        }
      }

      signal.throwIfAborted();
      submitted = true;
      const result = await this.client.interactions.create({
        model: MODEL,
        input: input ?? prompt,
        response_format: { type: 'audio', mime_type: params.format === 'wav' ? 'audio/wav' : 'audio/mp3' },
        ...(continuation && { previous_interaction_id: continuation }),
      }, { signal, timeout: TIMEOUT, maxRetries: 0 });

      const lyrics: string[] = [];
      let track: Buffer | undefined;
      let mimeType = '';
      for (const step of result.steps ?? []) {
        if (step.type !== 'model_output') continue;
        for (const part of step.content ?? []) {
          if (part.type === 'text' && part.text) lyrics.push(part.text);
          if (part.type !== 'audio' || !part.data) continue;
          if (track || part.data.length > Math.ceil(MAX_OUTPUT / 3) * 4) throw new Error('Invalid track');
          track = Buffer.from(part.data, 'base64');
          mimeType = part.mime_type?.split(';')[0].trim().toLowerCase() ?? '';
        }
      }
      if (!track?.length || result.status !== 'completed') throw new Error('No completed song');
      return {
        bytes: track,
        mimeType: mimeType === 'audio/mp3' ? 'audio/mpeg' : mimeType,
        songText: lyrics.join('\n').trim() || undefined,
        continuation: result.id,
      };
    } catch (error) {
      throw musicFailure(error, submitted, !!continuation);
    } finally {
      if (uploaded) {
        // The Files API also expires temporary files if cleanup is interrupted.
        await this.client.files.delete({ name: uploaded, config: { abortSignal: AbortSignal.timeout(10_000) } })
          .catch(() => undefined);
      }
    }
  }
}

function musicFailure(error: unknown, submitted: boolean, edit: boolean) {
  const status = Number((error as { status?: number })?.status);
  if (status === 429) {
    return new MusicGenerationFailure('music_rate_limited', 429, 'Music generation quota reached. Try again later.');
  }
  if (status === 400 || status === 404) {
    const message = edit
      ? 'This edit was rejected or the song session expired. Try different instructions or start a new track.'
      : 'The provider rejected this request. Use original lyrics and an instrumental reference without vocals or speech.';
    return new MusicGenerationFailure('music_rejected', 422, message);
  }
  if (status === 401 || status === 403) {
    return new MusicGenerationFailure('music_unavailable', 503, 'Music generation is unavailable with the configured credentials.');
  }
  return new MusicGenerationFailure('music_provider_failed', 502,
    submitted ? 'Music generation could not be confirmed. Check your library before trying again.' : 'Could not upload the instrumental reference.',
    submitted);
}
