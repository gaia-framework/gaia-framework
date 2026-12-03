import { z } from 'zod';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';

const time = z.number().finite().nonnegative();
const transcript = z.object({
  event_id: z.string().min(1),
  delta: z.string().max(65536),
  start_ms: time,
  end_ms: time
});
const started = z.object({
  session: z.object({
    id: z.string().min(1),
    model: z.string(),
    store: z.literal(false),
    delegation: z.object({ type: z.enum(['client', 'responses']) }),
    audio: z.object({ output: z.object({ voice: z.string() }) })
  })
});
const usage = z.object({ usage: z.object({ seconds: time }) });
const delegation = z.object({ delegation: z.object({ id: z.string().min(1) }), offset_ms: time });
const commandError = z.object({ error: z.object({ code: z.string(), message: z.string(), client_event_id: z.string().optional() }) });
const acknowledgment = z.object({ client_event_id: z.string().min(1), type: z.string() });
const reflectedAudio = z.object({
  type: z.literal('session.output_audio.delta'),
  delta: z.string().max(256000),
  start_ms: time,
  end_ms: time
});

/** Reflected PCM is documented but absent from the SDK sideband union. Validate it at this boundary. */
export function parseReflectedAudio(value: unknown): Extract<VoiceProviderEvent, { type: 'archive_audio' }> | undefined {
  const result = reflectedAudio.safeParse(value);

  if (!result.success)
    return undefined;

  const { delta, start_ms: startMs, end_ms: endMs } = result.data;

  if (endMs <= startMs || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(delta))
    return undefined;

  const pcm = Buffer.from(delta, 'base64');
  const samples = (endMs - startMs) * 24;

  if (!pcm.byteLength || pcm.byteLength % 2 || Math.abs(samples - pcm.byteLength / 2) > 0.51)
    return undefined;

  return {
    type: 'archive_audio',
    pcm,
    startMs,
    endMs
  };
}

/** Only primary data-channel events produce canonical captions, delegation and usage. */
export function mapLiveRtcEvent(value: unknown, expected: 'client' | 'responses' = 'client'): VoiceProviderEvent[] {
  if (!value || typeof value !== 'object' || !('type' in value))
    return [];

  switch (value.type) {
    case 'session.started':
      {
        const { session } = started.parse(value);
        if (session.delegation.type !== expected) throw new Error('Unexpected Live delegation mode');

        return [
          {
            type: 'ready',
            providerSessionId: session.id,
            model: session.model,
            voice: session.audio.output.voice,
            sampleRate: 24000
          }
        ];
      }
    case 'session.paused':
    case 'session.resumed':
      // Standby changes provider inference state. The same media connection stays ready.
      return [];
    case 'session.input_transcript.delta':
    case 'session.output_transcript.delta':
      {
        const item = transcript.parse(value);

        if (item.end_ms < item.start_ms)
          throw new Error('Invalid transcript range');

        return [
          {
            type: 'transcript',
            id: item.event_id,
            speaker: value.type === 'session.input_transcript.delta' ? 'user' : 'assistant',
            text: item.delta,
            startMs: item.start_ms,
            endMs: item.end_ms
          }
        ];
      }
    case 'session.delegation.created':
      {
        const item = delegation.parse(value);

        return [{ type: 'delegation', id: item.delegation.id, offsetMs: item.offset_ms }];
      }
    case 'session.usage.updated':
      return [{ type: 'usage', seconds: usage.parse(value).usage.seconds, final: false }];
    case 'session.closed':
      return [{ type: 'usage', seconds: usage.parse(value).usage.seconds, final: true }, { type: 'closed' }];
    case 'error':
      {
        const { error } = commandError.parse(value);

        return [
          {
            type: 'error',
            code: error.code,
            message: error.message,
            commandId: error.client_event_id,
            fatal: expected === 'responses' && error.code === 'responses_validation_failed'
          }
        ];
      }
    default:
      {
        const ack = acknowledgment.safeParse(value);

        return ack.success ? [{ type: 'ack', commandId: ack.data.client_event_id, commandType: ack.data.type }] : [];
      }
  }
}
