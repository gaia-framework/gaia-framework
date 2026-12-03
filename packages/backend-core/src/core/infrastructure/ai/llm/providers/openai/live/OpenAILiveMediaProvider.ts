import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../di/types.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceProvider, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { OpenAILiveProvider } from './OpenAILiveProvider.js';
import { VoiceMediaWorkerDirectory } from '../../../../../services/voice/media/VoiceMediaWorkerDirectory.js';
import { MediaAdmissionSchema } from '../../../../../services/voice/media/VoiceMediaWorkerSession.js';
import { VoiceMediaWorkerConnection } from '../../../../../services/voice/media/VoiceMediaWorkerConnection.js';

@injectable()
export class OpenAILiveMediaProvider implements VoiceProvider {
  private readonly legacy: OpenAILiveProvider;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.VoiceMediaWorkerDirectory) private readonly workers: VoiceMediaWorkerDirectory
  ) {
    this.legacy = new OpenAILiveProvider(config);
  }

  model() {
    const model = this.legacy.model();

    if (this.rollback)
      return model;

    model.appTransports = {
      supported: ['websocket', 'webrtc'],
      preferred: this.config.getOptionalString('ai.speech.live.clientTransport') === 'webrtc' ? 'webrtc' : 'websocket',
      websocketFallbackEnabled: this.config.getOptionalBoolean('ai.speech.live.websocketFallbackEnabled') ?? true
    };
    model.capabilities.alignedAssistantRecording = true;
    model.availability.configured &&= this.workers.available;

    return model;
  }

  private get rollback(): boolean {
    return this.config.getOptionalBoolean('voiceMedia.primaryWebSocketRollback') ?? false;
  }

  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void) {
    if (this.rollback)
      return this.legacy.connect(input, receive);

    if (input.responsesBackend)
      throw new Error('Local Responses delegation requires an in-process gateway; the remote media worker cannot own it.');

    const session = input.session;

    if (!session)
      throw new Error('GAIA voice session identity is required');

    const worker = this.workers.select();

    return new VoiceMediaWorkerConnection(worker.endpoint, worker.secret, {
      version: 1,
      type: 'start',
      sessionId: session.sessionId,
      userId: session.userId,
      ownerId: session.ownerId,
      epoch: session.epoch,
      generation: session.generation,
      model: MediaAdmissionSchema.shape.model.parse(input.model),
      voice: input.voice,
      instructions: input.instructions,
      history: input.history,
      responsesPlan: MediaAdmissionSchema.shape.responsesPlan.parse(input.responsesPlan),
      transport: session.clientTransport ?? 'websocket',
      mediaGeneration: session.mediaGeneration ?? session.generation
    }, input.signal, receive);
  }
}
