import type { VoiceContextKind } from '../../../../domain/ports/speech/VoiceProvider.js';
import type { VoiceIdentity, VoiceImageReceipt, VoiceSessionRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';

/** Receipt time of the user revision committed by a transcript batch. */
export interface PersistedVoiceInput {
  revision: number;
  receivedAtMonotonic: number;
}

export interface VoiceDelegationSession {
  readonly identity: VoiceIdentity & Pick<VoiceSessionRecord, 'tools' | 'clientTransport'>;
  readonly contextRevision: number;
  imageReceipt?(receipt: VoiceImageReceipt): void;
  entries(): VoiceTranscriptEntry[];
  context(
    kind: Exclude<VoiceContextKind, 'instructions'>,
    content: string,
    delegationId: string | null,
    commandId: string,
    presentation?: 'task_result'
  ): void;
  emit(type: string, payload: Record<string, unknown>): void;
}
