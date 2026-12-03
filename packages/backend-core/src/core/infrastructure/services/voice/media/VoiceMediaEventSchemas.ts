import { z } from 'zod';
const count = z.number().int().nonnegative();
const range = z.object({ startSample: count, endSample: count });
export const transcriptEntrySchema = z.object({
  id: z.string(),
  messageId: z.string(),
  sessionId: z.string(),
  epoch: count,
  speaker: z.enum(['user', 'assistant']),
  index: count,
  revision: count,
  text: z.string().max(100000),
  startMs: z.number(),
  endMs: z.number(),
  partial: z.boolean()
});
export const mediaEventSchemas = [
  z.object({
    type: z.literal('media'),
    grant: z.object({
      transport: z.literal('webrtc'),
      mediaGeneration: count,
      url: z.string().url(),
      token: z.string().max(8192),
      room: z.string(),
      identity: z.string(),
      assistantIdentity: z.string(),
      assistantTrack: z.string(),
      microphoneTrack: z.string()
    })
  }),
  z.object({
    type: z.literal('media_state'),
    state: z.enum(['connected', 'reconnecting', 'disconnected']),
    mediaGeneration: count
  }),
  z.object({
    type: z.literal('recording'),
    update: z.object({
      status: z.enum(['off', 'active', 'finalizing', 'available', 'partial', 'failed']),
      fullCallActive: z.boolean(),
      reason: z.string().optional(),
      segment: z.object({
        id: z.string(),
        sessionId: z.string(),
        epoch: count,
        index: count,
        kind: z.enum(['assistant', 'full_call']),
        status: z.enum(['finalizing', 'available', 'partial', 'failed']),
        startMs: z.number(),
        endMs: z.number(),
        mediaId: z.string().optional(),
        sampleRate: z.number(),
        channels: z.union([z.literal(1), z.literal(2)]),
        timing: z.enum(['gaia_monotonic', 'provider_timestamp']),
        outputProvenance: z.literal('generated'),
        gaps: z.array(z.object({
          startMs: z.number(),
          endMs: z.number(),
          track: z.enum(['input', 'output']),
          reason: z.string()
        }))
      }).optional()
    })
  }),
  z.object({
    type: z.literal('clip'),
    entry: transcriptEntrySchema,
    clip: z.object({
      id: z.string(),
      sessionId: z.string(),
      epoch: count,
      entryId: z.string(),
      revision: count,
      status: z.enum(['preparing', 'available', 'partial', 'unavailable', 'disabled']),
      reason: z.enum([
        'missing_audio',
        'conflicting_audio',
        'storage_failed',
        'recording_policy',
        'timing_unavailable',
        'boundary_unresolved'
      ]).optional(),
      mediaId: z.string().optional(),
      startSample: count,
      endSample: count,
      captionEndSample: count.optional(),
      sources: z.array(range.extend({ sourceId: z.string(), segmentId: z.string(), offsetSamples: count })).max(10000),
      gaps: z.array(range).max(10000)
    })
  }),
] as const;
