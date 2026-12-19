import type { RealtimeVoiceInfo } from '../models/realtime/RealtimeProviders.js';

export type VoiceDelegationMode = 'client' | 'responses';

/** One H.264 Annex B access unit. Restart with in-band parameter sets and an IDR. */
export interface VoiceH264Frame {
  h264: string;
  timestampMs: number;
  sequence: number;
}

export interface VoiceModel {
  id: string;
  displayName: string;
  isDefault?: boolean;
  provider: string;
  providerModel: string;
  runtime: 'realtime' | 'live';
  protocolVersion: 0 | 1;
  websocketRoute: '/realtime' | '/live';
  voices: RealtimeVoiceInfo[];
  defaultVoice: string;
  defaultDelegationMode?: VoiceDelegationMode;
  appTransports?: {
    supported: Array<'websocket' | 'webrtc'>;
    preferred: 'websocket' | 'webrtc';
    websocketFallbackEnabled: boolean
  };
  audio: { encoding: 'pcm16le'; sampleRate: number; channels: 1 };
  capabilities: {
    continuousAudio: boolean;
    /** Optional camera frames during a call. Never part of conversation history. */
    continuousVideo?: boolean;
    /** When present, the maximum negotiated H.264 stream rate. */
    videoStreamFps?: number;
    delegationModes?: Array<'client' | 'responses'>;
    delegatedWork: boolean;
    textContext: boolean;
    assistantRecording: boolean;
    fullCallRecording: boolean;
    alignedAssistantRecording?: boolean
  };
  availability: { configured: boolean; access: 'unverified' };
}

export interface VoiceCatalog {
  protocolVersions: number[];
  models: VoiceModel[]
}

export interface VoiceSessionSummary {
  sessionId: string;
  conversationId: string;
  modelId: string;
  voice: string;
  status: string;
  startedAt: number;
  updatedAt: number;
  recordingStatus: string;
}

export interface VoiceSessionPage {
  sessions: VoiceSessionSummary[];
  nextCursor?: string
}

export interface VoiceSessionIdentity {
  sessionId: string;
  epoch: number;
  generation: number
}

export interface VoiceMediaGrant {
  transport: 'webrtc';
  mediaGeneration: number;
  url: string;
  token: string;
  room: string;
  identity: string;
  assistantIdentity: string;
  assistantTrack: string;
  microphoneTrack: string;
}

export interface VoiceSessionEvent extends VoiceSessionIdentity {
  version: 1;
  type: string;
  conversationId: string;
  sequence: number;
  commandId?: string;
  payload: Record<string, unknown>;
}

export interface VoiceRecordingSegment {
  id: string;
  sessionId: string;
  epoch: number;
  index: number;
  kind: 'assistant' | 'full_call';
  status: 'finalizing' | 'available' | 'partial' | 'failed';
  startMs: number;
  endMs: number;
  mediaId?: string;
  sampleRate: number;
  channels: 1 | 2;
  timing: 'gaia_monotonic' | 'provider_timestamp';
  outputProvenance: 'generated';
  gaps: Array<{
    startMs: number;
    endMs: number;
    track: 'input' | 'output';
    reason: string
  }>;
  states?: Array<{
    atMs: number;
    microphoneMuted: boolean;
    outputSuppressed: boolean;
    mediaConnected: boolean
  }>;
  media?: {
    type: 'audio';
    mediaId: string;
    url: string;
    urlExpiresAt: string
  };
}

export interface VoiceTranscriptEntry {
  id: string;
  messageId: string;
  /** Position of the saved message in conversation history, when available. */
  messageSequence?: number;
  sessionId: string;
  epoch: number;
  speaker: 'user' | 'assistant';
  index: number;
  revision: number;
  text: string;
  startMs: number;
  endMs: number;
  partial: boolean;
}

/** Honest replay scope: untimed primary audio can replay the session, not an exact caption clip. */
export type VoiceEntryReplay = {
  sessionId: string;
  entryId: string;
  scope: 'session';
  reason: 'message_timing_unavailable';
  recordings: VoiceRecordingSegment[];
} | {
  sessionId: string;
  entryId: string;
  scope: 'message';
  revision: number;
  status: 'preparing' | 'available' | 'partial' | 'unavailable' | 'disabled';
  reason?: string;
  mediaId?: string;
  media?: {
    type: 'audio';
    mediaId: string;
    url: string;
    urlExpiresAt?: string
  };
  coverage?: {
    startSample: number;
    endSample: number;
    sampleRate: number;
    gaps: Array<{ startSample: number; endSample: number }>
  };
};

export interface VoiceToolReceipt {
  resourceId: string;
  revision: number;
  confirmation: string;
}

export interface VoiceSessionRecovery {
  receipts?: VoiceToolReceipt[];
  pendingRequests?: VoicePendingRequest[];
  session: VoiceSessionIdentity & {
    delegationMode?: VoiceDelegationMode;
    conversationId: string;
    modelId: string;
    voice: string;
    status: string;
    usageSeconds?: number;
    usageComplete: boolean;
    recordingStatus: string;
    /** Existing owner's lease; advisory for bounded reconnect preparation. Admission remains server-authorized. */
    leaseExpiresAt?: number;
    clientTransport?: 'websocket' | 'webrtc';
    mediaGeneration?: number;

    /** Pinned backend resolver profile; absent historical values retain legacy behavior. */
    intentReviewProfile?: 'legacy' | 'scoped'
  };
  entries: VoiceTranscriptEntry[];
  recordings: VoiceRecordingSegment[];
  tasks: Array<{
    taskId: string;
    runId: string;
    status: string;
    contextRevision: number
  }>;
}

export interface VoicePendingRequest {
  id: string;
  revision: number;
  state: 'collecting' | 'awaiting_clarification' | 'accepted_for_dispatch' | 'admitted' | 'resolved' | 'cancelled' | 'needs_attention';
  summary: string;
  question?: {
    id: string;
    text: string;
    source?: 'live' | 'backend';
    messageId?: string
  };
  runId?: string;
  originMessageId?: string;
  displayName?: string;
}

export interface VoiceRequestDecision {
  expectedRevision: number;
  commandId: string
}

export interface VoiceRequestAnswer extends VoiceRequestDecision {
  questionId: string;
  text: string
}

export interface VoiceRequestReceipt {
  status: 'accepted';
  request: VoicePendingRequest
}

export interface VoiceRtcPlaybackReport {
  mediaGeneration: number;
  playbackSeconds: number;
  playing: boolean;
  receivedBytes?: number;
  sentBytes?: number;
  audioEnergy?: number;
  packetsReceived?: number;
  concealedSamples?: number;
  jitter?: number;
  room: string;
  assistantTrackId: string;
  microphoneTrackId: string;
  provenance: 'rtc_track_statistics';
}
