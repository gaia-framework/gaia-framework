import type { ServerEvent } from 'openai/resources/live/live';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';

export function mapLiveEvent(event: ServerEvent, expected: 'client' | 'responses' = 'client'): VoiceProviderEvent[] {
  switch (event.type) {
    case 'session.started':
      {
        const session = event.session;
        const format = session.audio?.format;
        const voice = session.audio?.output?.voice;

        if (session.store !== false || session.delegation?.type !== expected || format?.type !== 'audio/pcm') {
          return [
            {
              type: 'error',
              code: 'live_configuration_mismatch',
              message: 'Provider did not confirm the requested non-storing delegation mode and PCM audio.',
              fatal: true
            }
          ];
        }

        return [
          {
            type: 'ready',
            providerSessionId: session.id,
            model: session.model,
            voice: typeof voice === 'string' ? voice : '',
            sampleRate: format.rate
          }
        ];
      }
    case 'session.output_audio.delta':
      return [{ type: 'audio', pcm: Buffer.from(event.delta, 'base64') }];
    case 'session.input_transcript.delta':
    case 'session.output_transcript.delta':
      return [
        {
          type: 'transcript',
          id: event.event_id,
          speaker: event.type === 'session.input_transcript.delta' ? 'user' : 'assistant',
          text: event.delta,
          startMs: event.start_ms,
          endMs: event.end_ms
        }
      ];
    case 'session.delegation.created':
      return [{ type: 'delegation', id: event.delegation.id, offsetMs: event.offset_ms }];
    case 'session.usage.updated':
      return [{ type: 'usage', seconds: event.usage.seconds, final: false }];
    case 'session.closed':
      return [{ type: 'usage', seconds: event.usage.seconds, final: true }, { type: 'closed' }];
    case 'error':
      return [
        {
          type: 'error',
          code: event.error.code,
          message: event.error.message,
          commandId: event.error.client_event_id,
          fatal: expected === 'responses' && event.error.code === 'responses_validation_failed'
        }
      ];
    default:
      return 'client_event_id' in event && event.client_event_id
        ? [{ type: 'ack', commandId: event.client_event_id, commandType: event.type }] : [];
  }
}
