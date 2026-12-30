import type { VoiceH264Frame } from '../../models/voice/VoiceSession.js';
import type { ReasoningEffort } from '../../models/llms/LLMSettings.js';
import type { FunctionToolSchema } from '../../models/tools/schemas/FunctionToolSchema.js';

/** In-process transport option. Supply only session-authorized schemas and a Run-owned gateway. */
export interface VoiceResponsesBackend {
  model: string;
  reasoningEffort?: Exclude<ReasoningEffort, 'max'>;
  instructions: string;
  functions: readonly FunctionToolSchema[];
  /** GAIA reconciles the transcript and owns execution and spoken receipts for these functions. */
  voiceTaskFunctions?: readonly string[];
  resolveCall(
    call: {
      delegationId: string;
      responseId: string;
      callId: string;
      name: string;
      arguments: Record<string, unknown>;
    },
    signal: AbortSignal,
    requestVoiceTask: () => void,
  ): Promise<string>;
}

/** Serializable API-owned settings for a hosted reasoning session. Tool execution stays in GAIA. */
export interface VoiceResponsesPlan {
  model: string;
  instructions: string;
  functions: readonly FunctionToolSchema[];
}

export interface VoiceProviderStart {
  /** The Code client batches capture and schedules playback on its own audio clock. */
  clientPacedAudio?: boolean;
  responsesPlan?: VoiceResponsesPlan;
  responsesBackend?: VoiceResponsesBackend;
  session?: VoiceSessionRecord;
  model: string;
  voice: string;
  instructions: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  signal: AbortSignal;
}

export type VoiceProviderEvent =
  | {
      type: 'ready';
      providerSessionId: string;
      model: string;
      voice: string;
      sampleRate: number;
    }
  | { type: 'audio'; pcm: Uint8Array }
  | { type: 'interrupted' }
  | { type: 'receipt_audio'; commandId: string; receivedAt: number }
  | {
      type: 'archive_audio';
      pcm: Uint8Array;
      startMs: number;
      endMs: number;
    }
  | { type: 'archive_state'; status: 'connected' | 'interrupted'; reason?: string }
  | {
      type: 'audio_discarded';
      samples: number;
      direction: 'input' | 'output';
      reason: string;
    }
  | { type: 'media'; grant: VoiceRoomGrant }
  | { type: 'media_state'; state: 'connected' | 'reconnecting' | 'disconnected'; mediaGeneration: number }
  | { type: 'recording'; update: VoiceRecordingUpdate }
  | { type: 'clip'; entry: VoiceTranscriptEntry; clip: VoiceMessageClip }
  /** Temporary display only. Empty text retires this turn, even if it was interrupted. */
  | { type: 'caption_preview'; id: string; speaker: 'user' | 'assistant'; text: string }
  | {
      type: 'transcript';
      /** The provider has finalized a complete, independently timed reply. */
      completeReply?: boolean;
      id: string;
      speaker: 'user' | 'assistant';
      text: string;
      startMs: number;
      endMs: number;
    }
  | { type: 'delegation'; id: string; offsetMs: number }
  | { type: 'delegation_pending'; active: boolean }
  | { type: 'ack'; commandId: string; commandType: string }
  | { type: 'usage'; seconds: number; final: boolean }
  | { type: 'closed'; reason?: 'expired'; transportLost?: true }
  | {
      type: 'error';
      code: string;
      message: string;
      fatal: boolean;
        transportLost?: true;
      recoverable?: boolean;
      commandId?: string;
      /** Internal diagnostics only; never include provider bodies, headers, credentials or user input. */
      diagnostic?: { stage: string; httpStatus?: number };
    };

export const voiceContextKinds = ['thinking', 'commentary', 'instructions', 'receipt', 'reply'] as const;
export type VoiceContextKind = (typeof voiceContextKinds)[number];

/** Private worker metadata. Only the prepared public wording may be sent to the voice model. */
export interface VoiceTaskAnnouncement {
  task: string;
  speech: string;
  /** Confirmed by the approval store or a saved rejected tool invocation. */
  rejected?: boolean;
}

export interface VoiceProviderConnection {
  /** True only at a safe boundary with no in-flight speech or provider task. */
  betweenTurns?(): boolean;
  /** Present only when a separately owned GAIA media runtime handles capture/recordings. */
  readonly media?: VoiceManagedMedia;
  appendAudio(pcm: Uint8Array): void;
  appendVideo?(jpeg: string): void;
  appendH264?(frame: VoiceH264Frame): void;
  appendContext(
    kind: VoiceContextKind,
    content: string,
    delegationId: string | null,
    commandId: string,
    announcement?: VoiceTaskAnnouncement,
  ): void;
  setMicrophoneMuted(muted: boolean, commandId: string): void;
  close(): Promise<void>;
}

export interface VoiceManagedMedia {
  ready(mediaGeneration: number): void;
  output(muted: boolean): void;
  recording(enabled: boolean): void;
  projected(entry: VoiceTranscriptEntry): void;
}

export interface VoiceProvider {
  model(): VoiceModel;
  /** Optional provider-specific reasoning model for hosted Responses delegation. */
  responsesModel?(): string;
  connect(input: VoiceProviderStart, receive: (event: VoiceProviderEvent) => void): VoiceProviderConnection;
}

import type { VoiceModel } from '../../models/voice/VoiceSession.js';
import type { VoiceSessionRecord, VoiceTranscriptEntry } from '../../models/voice/VoiceSession.js';
import type { VoiceRoomGrant } from './VoiceRoom.js';
import type { VoiceRecordingUpdate } from './VoiceRecordingService.js';
import type { VoiceMessageClip } from '../../models/voice/VoiceMessageClip.js';
