import { expect } from 'chai';
import { VoiceTranscriptProjection } from './VoiceTranscriptProjection.js';
import type { VoiceTranscriptFragment } from '../../models/voice/VoiceSession.js';

describe('Live transcript projection', () => {
  let id = 0;

  const fragment = (sequence: number, speaker: 'user' | 'assistant', text: string, startMs: number): VoiceTranscriptFragment => ({
    id: `event-${sequence}`,
    sessionId: 'session',
    epoch: 1,
    sequence,
    speaker,
    text,
    startMs,
    endMs: startMs + 100,
    receivedAt: sequence,
  });

  it('retains exact text, independent overlap, stable rows and revisions', () => {
    const projection = new VoiceTranscriptProjection(() => `id-${++id}`);
    const user = projection.append(fragment(1, 'user', 'Hello ', 0))!;
    const assistant = projection.append(fragment(2, 'assistant', 'Yes', 0))!;
    const revised = projection.append(fragment(3, 'user', 'there.', 100))!;

    expect(revised.id).to.equal(user.id);
    expect(revised.text).to.equal('Hello there.');
    expect(revised.revision).to.equal(2);
    expect(assistant.id).not.to.equal(user.id);
    expect(projection.append(fragment(3, 'user', 'there.', 100))).to.be.undefined;
    expect(projection.snapshot().map(entry => entry.index)).to.deep.equal([0, 1]);
  });

  it('routes late fragments to their earlier row without fabricating turn completion', () => {
    const projection = new VoiceTranscriptProjection(() => `id-${++id}`);
    const first = projection.append(fragment(1, 'assistant', 'One', 0))!;
    const second = projection.append(fragment(2, 'assistant', 'Two', 9_000))!;
    const late = projection.append(fragment(3, 'assistant', '.', 100))!;

    expect(late.id).to.equal(first.id);
    expect(late.text).to.equal('One.');
    expect(second.index).to.equal(1);
    expect(late.partial).to.equal(true);
  });
});
