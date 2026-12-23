import { liveVideoH264 } from '../../../../../../shared/utils/voice/LiveVideoH264.js';
import { liveVideoJpeg } from '../../../../../../shared/utils/voice/LiveVideoJpeg.js';
import { z } from 'zod';

const id = z.string().min(1).max(128);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const base = { version: z.literal(1), id };
const session = {
  ...base,
  sessionId: id,
  epoch: z.number().int().positive(),
  generation: z.number().int().positive()
};
export const VoiceSessionCommandSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('voice.session.configure'),
    payload: z.object({
      conversationId: id,
      modelId: id,
      voice: id.optional(),
      recoverSessionId: id.optional(),
      delegationMode: z.enum(['client', 'responses']).optional(),
      voiceInstructions: z.string().trim().max(8_000).nullish(),
      clientCapabilities: z.object({ transports: z.array(z.enum(['websocket', 'webrtc'])).min(1).max(2), subagents: z.boolean().optional(), agentTeams: z.boolean().optional() }).strict().optional(),
      tools: z.array(z.object({ name: id }).strict()).nullish()
    }).strict()
  }).strict(),
  z.object({
    ...session,
    type: z.literal('voice.input.video'),
    payload: z.union([liveVideoH264, z.object({ jpeg: liveVideoJpeg }).strict()])
  }).strict(),
  z.object({ ...session, type: z.literal('voice.microphone.mute'), payload: z.object({ muted: z.boolean() }).strict() }).strict(),
  z.object({
    ...session,
    type: z.literal('voice.output.control'),
    payload: z.object({ muted: z.boolean(), clear: z.boolean() }).strict()
  }).strict(),
  z.object({ ...session, type: z.literal('voice.recording.set'), payload: z.object({ enabled: z.boolean() }).strict() }).strict(),
  z.object({
    ...session,
    type: z.literal('voice.media.ready'),
    payload: z.object({ mediaGeneration: z.number().int().positive() }).strict()
  }).strict(),
  z.object({
    ...session,
    type: z.literal('voice.media.report'),
    payload: z.object({
      mediaGeneration: z.number().int().positive(),
      playbackSeconds: z.number().finite().nonnegative(),
      playing: z.boolean(),
      receivedBytes: count.optional(),
      sentBytes: count.optional(),
      audioEnergy: z.number().finite().nonnegative().optional(),
      packetsReceived: count.optional(),
      concealedSamples: count.optional(),
      jitter: z.number().finite().nonnegative().optional(),
      room: z.string().max(128),
      assistantTrackId: z.string().max(128),
      microphoneTrackId: z.string().max(128),
      provenance: z.literal('rtc_track_statistics'),
    }).strict()
  }).strict(),
  z.object({
    ...session,
    type: z.literal('voice.input.text'),
    payload: z.object({
      text: z.string().trim().max(8_000),
      imageMediaIds: z.array(id).max(4).optional()
    }).strict()
      .refine(input => Boolean(input.text || input.imageMediaIds?.length), 'Send text or an image.')
  }).strict(),
  z.object({
    ...session,
    type: z.literal('voice.playback.report'),
    payload: z.object({
      receivedSequence: count,
      playedSamples: count,
      queuedSamples: count,
      discardedSamples: count
    }).strict()
  }).strict(),
  z.object({ ...session, type: z.literal('voice.session.close'), payload: z.object({}).strict().optional() }).strict(),
]);
