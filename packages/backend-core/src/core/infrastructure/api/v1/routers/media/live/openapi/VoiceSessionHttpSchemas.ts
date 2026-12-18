import { z } from 'zod';

const epoch = z.number();
const status = z.enum(['connecting', 'active', 'disconnected', 'closing', 'closed', 'failed']);
const recordingStatus = z.enum(['off', 'active', 'finalizing', 'available', 'partial', 'failed']);
export const voiceSummary = z.object({
  sessionId: z.string(),
  conversationId: z.string(),
  modelId: z.string(),
  voice: z.string(),
  status,
  startedAt: epoch,
  updatedAt: epoch,
  recordingStatus,
});
const playback = z.object({
  epoch,
  receivedSequence: z.number(),
  playedSamples: z.number(),
  queuedSamples: z.number(),
  discardedSamples: z.number(),
  reportedAt: epoch,
  provenance: z.literal('client_reported'),
});
const rtcPlayback = z.object({
  epoch,
  reportedAt: epoch,
  mediaGeneration: z.number(),
  playbackSeconds: z.number(),
  playing: z.boolean(),
  receivedBytes: z.number().optional(),
  sentBytes: z.number().optional(),
  audioEnergy: z.number().optional(),
  packetsReceived: z.number().optional(),
  concealedSamples: z.number().optional(),
  jitter: z.number().optional(),
  room: z.string(),
  assistantTrackId: z.string(),
  microphoneTrackId: z.string(),
  provenance: z.literal('rtc_track_statistics'),
});
export const voiceSession = voiceSummary
  .extend({
    epoch,
    generation: z.number(),
    contextRevision: z.number(),
    leaseExpiresAt: epoch,
    usageSeconds: z.number().optional(),
    usageComplete: z.boolean(),
    supportsSubagents: z.boolean().optional().describe('Configuring client declared support for reviewing child approvals. Captured at admission; omitted on legacy sessions.'),
    clientTransport: z.enum(['websocket', 'webrtc']).optional(),
    mediaGeneration: z.number().optional(),
    fullCallRecordingEnabled: z.boolean().optional(),
    tools: z.array(z.object({ name: z.string() }).loose()).optional(),
    voiceInstructions: z.string().optional(),
    delegationMode: z.enum(['client', 'responses']).optional(),
    intentReviewProfile: z.enum(['legacy', 'scoped']).optional(),
    backendModels: z
      .object({
        intent: z.string().optional(),
        intentReasoningEffort: z.string().optional(),
        run: z.string().optional(),
        runReasoningEffort: z.string().optional(),
      })
      .optional(),
    reviewLeaseOwner: z.string().optional(),
    usageByEpoch: z.record(z.string(), z.object({ seconds: z.number(), complete: z.boolean() })).optional(),
    playback: playback.optional(),
    rtcPlayback: rtcPlayback.optional(),
  })
  .meta({ id: 'VoiceSession' });
export const voiceTranscriptEntry = z.object({
  id: z.string(),
  messageId: z.string(),
  messageSequence: z.number().int().positive().optional().describe('Position of the saved message in conversation history, when available.'),
  sessionId: z.string(),
  epoch,
  speaker: z.enum(['user', 'assistant']),
  index: z.number(),
  revision: z.number(),
  text: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  partial: z.boolean(),
});
export const voiceRecording = z
  .object({
    id: z.string(),
    sessionId: z.string(),
    epoch,
    index: z.number(),
    kind: z.enum(['assistant', 'full_call']),
    status: z.enum(['finalizing', 'available', 'partial', 'failed']),
    startMs: z.number(),
    endMs: z.number(),
    mediaId: z.string().optional(),
    sampleRate: z.number(),
    channels: z.union([z.literal(1), z.literal(2)]),
    timing: z.enum(['gaia_monotonic', 'provider_timestamp']),
    outputProvenance: z.literal('generated'),
    sourceOnly: z.boolean().optional(),
    states: z
      .array(
        z.object({
          atMs: z.number(),
          microphoneMuted: z.boolean(),
          outputSuppressed: z.boolean(),
          mediaConnected: z.boolean(),
        }),
      )
      .optional(),
    gaps: z.array(
      z.object({ startMs: z.number(), endMs: z.number(), track: z.enum(['input', 'output']), reason: z.string() }),
    ),
    media: z
      .object({
        type: z.literal('audio'),
        mediaId: z.string(),
        url: z.string().optional(),
        urlExpiresAt: z.string().optional(),
      })
      .loose()
      .optional(),
  })
  .meta({ id: 'VoiceRecordingSegment' });
export const pendingVoiceRequest = z
  .object({
    id: z.string(),
    revision: z.number(),
    state: z.enum([
      'collecting',
      'awaiting_clarification',
      'accepted_for_dispatch',
      'admitted',
      'resolved',
      'cancelled',
      'needs_attention',
    ]),
    summary: z.string(),
    question: z
      .object({
        id: z.string(),
        text: z.string(),
        source: z.enum(['live', 'backend']).optional(),
        messageId: z.string().optional(),
      })
      .optional(),
    originMessageId: z.string().optional(),
    displayName: z.string().optional(),
    runId: z.string().optional(),
  })
  .meta({ id: 'PendingVoiceRequest' });
export const voiceModel = z.object({
  id: z.string(),
  displayName: z.string(),
  provider: z.string(),
  providerModel: z.string(),
  runtime: z.enum(['realtime', 'live']),
  protocolVersion: z.union([z.literal(0), z.literal(1)]),
  websocketRoute: z.enum(['/realtime', '/live']),
  voices: z.array(
    z.object({
      id: z.string(),
      displayName: z.string(),
      type: z.string().optional(),
      tone: z.string().optional(),
      description: z.string().optional(),
    }),
  ),
  defaultVoice: z.string(),
  defaultDelegationMode: z.enum(['client', 'responses']).optional(),
  isDefault: z.boolean().optional(),
  audio: z.object({ encoding: z.literal('pcm16le'), sampleRate: z.number(), channels: z.literal(1) }),
  appTransports: z
    .object({
      supported: z.array(z.enum(['websocket', 'webrtc'])),
      preferred: z.enum(['websocket', 'webrtc']),
      websocketFallbackEnabled: z.boolean(),
    })
    .optional(),
  capabilities: z.object({
    continuousAudio: z.boolean(),
    continuousVideo: z.boolean().optional(),
    videoStreamFps: z.number().int().min(1).max(60).optional(),
    delegationModes: z.array(z.enum(['client', 'responses'])).optional(),
    delegatedWork: z.boolean(),
    textContext: z.boolean(),
    assistantRecording: z.boolean(),
    fullCallRecording: z.boolean(),
    alignedAssistantRecording: z.boolean().optional(),
  }),
  availability: z.object({ configured: z.boolean(), access: z.literal('unverified') }),
});
export const voiceReplay = z.union([
  z.object({
    sessionId: z.string(),
    entryId: z.string(),
    scope: z.literal('message'),
    revision: z.number(),
    status: z.enum(['preparing', 'available', 'partial', 'unavailable', 'disabled']),
    reason: z.string().optional(),
    mediaId: z.string().optional(),
    media: z
      .object({
        type: z.literal('audio'),
        mediaId: z.string(),
        url: z.string().optional(),
        urlExpiresAt: z.string().optional(),
      })
      .loose()
      .optional(),
    coverage: z
      .object({
        startSample: z.number(),
        endSample: z.number(),
        gaps: z.array(z.object({ startSample: z.number(), endSample: z.number() })),
        sampleRate: z.number(),
      })
      .optional(),
  }),
  z.object({
    sessionId: z.string(),
    entryId: z.string(),
    scope: z.literal('session'),
    reason: z.literal('message_timing_unavailable'),
    recordings: z.array(voiceRecording),
  }),
]);
