import { ZodError } from 'zod';
import { expect } from 'chai';
import { mapLiveRtcEvent, parseReflectedAudio } from './OpenAILiveRtcEventMapper.js';

describe('Live WebRTC event validation', () => {
  it('validates reflected ranges against complete 24 kHz samples', () => {
    const delta = Buffer.alloc(9600).toString('base64');

    expect(parseReflectedAudio({
      type: 'session.output_audio.delta',
      delta,
      start_ms: 200,
      end_ms: 400
    })?.pcm.byteLength).to.equal(9600);

    for (const value of [{ start_ms: 200, end_ms: 300 }, { start_ms: NaN, end_ms: 400 }, { start_ms: 400, end_ms: 200 }]) {
      expect(parseReflectedAudio({ type: 'session.output_audio.delta', delta, ...value })).to.be.undefined;
    }

    expect(parseReflectedAudio({ type: 'session.input_audio.append', audio: delta })).to.be.undefined;
  });

  it('negotiates RTC independently of a PCM startup format and fails closed on provider storage', () => {
    const session = {
      id: 'session',
      model: 'gpt-live-1.1',
      store: false,
      delegation: { type: 'client' },
      audio: { output: { voice: 'marin' } }
    };

    expect(mapLiveRtcEvent({ type: 'session.started', session })[0].type).to.equal('ready');
    expect(() => mapLiveRtcEvent({ type: 'session.started', session: { ...session, store: true } })).to.throw(ZodError);
  });

  it('ignores unfamiliar events and does not turn reflected audio into canonical output', () => {
    expect(mapLiveRtcEvent({ type: 'future.event' })).to.deep.equal([]);
    expect(mapLiveRtcEvent({
      type: 'session.output_audio.delta',
      delta: 'AAAA',
      start_ms: 0,
      end_ms: 1
    })).to.deep.equal([]);
  });
});
