import type {
  VoiceProviderEvent,
  VoiceProviderStart,
} from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceMediaWorkerDirectory } from './VoiceMediaWorkerDirectory.js';
import { MediaAdmissionSchema } from './VoiceMediaWorkerSession.js';
import { VoiceMediaWorkerConnection } from './VoiceMediaWorkerConnection.js';

export function connectVoiceMediaWorker(
  workers: VoiceMediaWorkerDirectory,
  input: VoiceProviderStart,
  receive: (event: VoiceProviderEvent) => void,
): VoiceMediaWorkerConnection {
  if (input.responsesBackend)
    throw new Error(
      'Local Responses delegation requires an in-process gateway; the remote media worker cannot own it.',
    );

  const session = input.session;

  if (!session) throw new Error('GAIA voice session identity is required');

  const worker = workers.select();

  return new VoiceMediaWorkerConnection(
    worker.endpoint,
    worker.secret,
    {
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
      ...(input.clientPacedAudio && { clientPacedAudio: true as const }),
      responsesPlan: MediaAdmissionSchema.shape.responsesPlan.parse(input.responsesPlan),
      transport: session.clientTransport ?? 'websocket',
      mediaGeneration: session.mediaGeneration ?? session.generation,
    },
    input.signal,
    receive,
  );
}
