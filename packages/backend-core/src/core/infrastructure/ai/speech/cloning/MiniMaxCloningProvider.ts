import { randomUUID } from 'node:crypto';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import type { AudioProcessingService } from '../../../../domain/ports/services/media/AudioProcessingService.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import type {
  CloneVoiceParams,
  SpeechCloningProvider,
} from '../../../../domain/ports/speech/SpeechCloningProvider.js';
import { SpeechSynthesisError } from '../../../../domain/errors/SpeechSynthesisError.js';
import { SpeechRecognitionError } from '../../../../domain/errors/SpeechRecognitionError.js';
import { VoiceManagementError } from '../../../../domain/models/voices/VoiceCloning.js';
import { miniMaxSpeechKey, miniMaxSpeechPost } from '../MiniMaxSpeechHttp.js';

const uploadResponse = z.object({
  file: z.object({ file_id: z.string().regex(/^[1-9]\d{0,18}$/) }),
});

@injectable()
export class MiniMaxCloningProvider implements SpeechCloningProvider {
  readonly id = 'minimax';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.AudioService) private readonly audio: AudioProcessingService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  async getAvailability() {
    return { available: !!miniMaxSpeechKey(this.config) && !!this.audio.toTranscriptionWav };
  }

  async cloneVoice(params: CloneVoiceParams) {
    if (
      !this.config.getOptionalBoolean('ai.speech.enableVoiceCloning') ||
      !(await this.getAvailability()).available
    ) {
      throw new VoiceManagementError(503, 'MiniMax voice cloning is unavailable.');
    }

    if (params.files.length !== 1) {
      throw new VoiceManagementError(400, 'MiniMax requires one voice sample.');
    }

    const signal = AbortSignal.timeout(120_000);
    const wav = await this.audio.toTranscriptionWav!(params.files[0].buffer, signal).catch(
      (error) => {
        if (error instanceof SpeechRecognitionError && error.category === 'rejection') {
          throw new VoiceManagementError(
            400,
            'The voice sample could not be decoded. Choose a supported audio recording.',
          );
        }

        throw error;
      },
    );
    // The local decoder emits a finite 44-byte WAV header and 24 kHz mono PCM16.
    const seconds = (wav.length - 44) / 48_000;
    if (seconds < 10 || seconds > 300) {
      throw new VoiceManagementError(
        400,
        'MiniMax requires a sample between 10 seconds and 5 minutes.',
      );
    }

    const form = new FormData();
    form.set('purpose', 'voice_clone');
    form.set('file', new File([new Uint8Array(wav)], 'sample.wav', { type: 'audio/wav' }));
    const response = await miniMaxSpeechPost(this.config, 'files/upload', form, signal);
    const upload = uploadResponse.safeParse(response);
    if (!upload.success) {
      throw new SpeechSynthesisError('invalid_output');
    }

    const fileId = upload.data.file.file_id;
    const externalVoiceId = 'gaia-' + randomUUID();
    try {
      // Preserve the provider's int64 identifier as a validated JSON integer.
      const body = '{"file_id":' + fileId + ',"voice_id":' + JSON.stringify(externalVoiceId) + '}';
      const result = await miniMaxSpeechPost(this.config, 'voice_clone', body, signal);
      if (!z.object({ input_sensitive: z.literal(false).optional() }).safeParse(result).success) {
        throw new VoiceManagementError(400, 'MiniMax declined the voice sample.');
      }

      return { provider: this.id, externalVoiceId };
    } finally {
      const cleanup = '{"file_id":' + fileId + ',"purpose":"voice_clone"}';
      await miniMaxSpeechPost(
        this.config,
        'files/delete',
        cleanup,
        AbortSignal.timeout(15_000),
      ).catch(() =>
        this.logger.error(
          'Could not remove a MiniMax voice sample. Administrator reconciliation is required.',
          { fileId },
        ),
      );
    }
  }

  async deleteVoice(voiceId: string) {
    try {
      await miniMaxSpeechPost(
        this.config,
        'delete_voice',
        JSON.stringify({ voice_type: 'voice_cloning', voice_id: voiceId }),
        AbortSignal.timeout(30_000),
      );
    } catch (error) {
      // Unused clones can expire upstream. A prior remote delete can also precede a failed local delete.
      const response = await miniMaxSpeechPost(
        this.config,
        'get_voice',
        JSON.stringify({ voice_type: 'voice_cloning' }),
        AbortSignal.timeout(10_000),
      );
      const catalog = z
        .object({ voice_cloning: z.array(z.object({ voice_id: z.string() })) })
        .safeParse(response);
      if (
        !catalog.success ||
        catalog.data.voice_cloning.some((voice) => voice.voice_id === voiceId)
      ) {
        throw error;
      }
    }
  }
}
