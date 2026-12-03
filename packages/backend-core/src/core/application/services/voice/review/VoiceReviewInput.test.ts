import assert from 'node:assert/strict';
import { admissionEntries, captureAdmissionEvidence, nextReviewSpan, consumeReviewSpan, spanIsCurrent } from './VoiceReviewInput.js';
import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';

function entry(text: string, id = 'entry'): VoiceTranscriptEntry {
  return {
    id,
    text,
    messageId: id,
    sessionId: 'session',
    epoch: 1,
    revision: 1,
    speaker: 'user',
    index: 1,
    startMs: 0,
    endMs: 500,
    partial: true
  };
}

function review(entries: VoiceTranscriptEntry[], previous: VoiceDelegationRecord[] = []) {
  return { id: 'review', inputSpan: nextReviewSpan(entries, previous) } as VoiceDelegationRecord;
}

describe('Captured voice review evidence', () => {
  it('bounds a delegated handoff while preserving multiple review batches', () => {
    const entries = [entry('A story. '.repeat(800) + ' Get weather in Monroe, Michigan.')];
    const evidence = captureAdmissionEvidence(entries);
    entries[0].text += ' A separate later request.';
    const captured = admissionEntries(entries, evidence);
    const first = review(captured);
    consumeReviewSpan(first, captured, first.inputSpan!.text.length);
    const second = nextReviewSpan(captured, [first], 'delegated_request');
    assert(second);
    assert(second.text.endsWith(' Get weather in Monroe, Michigan.'));
    assert(!second.text.includes('A separate later request'));
  });

  it('invalidates the whole captured handoff if an earlier entry changes or disappears', () => {
    const entries = [entry('Get weather for Monroe', 'first'), entry('Michigan', 'last')];
    const evidence = captureAdmissionEvidence(entries);
    entries[0].text = 'Cancel that weather request';

    assert.deepEqual(admissionEntries(entries, evidence), []);
    assert.deepEqual(admissionEntries(entries.slice(1), evidence), []);
  });

  it('does not consume a later delegated request when reviewing speech for changes to existing work', () => {
    const entries = [entry('Get the weather for Elizabeth, New Jersey.')];
    const control = Object.assign(review(entries), { reviewScope: 'existing_work' });
    consumeReviewSpan(control, entries, entries[0].text.length);

    assert.equal(nextReviewSpan(entries, [control], 'delegated_request')?.text, entries[0].text);
    assert.equal(nextReviewSpan(entries, [control], 'existing_work'), undefined);
  });

  it('retains a request split across transcript entries and only consumes its processed prefix', () => {
    const entries = [entry('Get the', 'first'), entry(' weather in Monroe. A story.', 'second')];
    const record = review(entries);

    assert.equal(record.inputSpan?.text, 'Get the\n weather in Monroe. A story.');

    consumeReviewSpan(record, entries, 'Get the\n weather in Monroe.'.length);
    const restored = JSON.parse(JSON.stringify(record)) as VoiceDelegationRecord;

    assert.equal(nextReviewSpan(entries, [restored])?.text, ' A story.');

    entries[0].text += ' current';

    assert.equal(
      spanIsCurrent(record.inputSpan!, entries),
      false,
      'An insertion before later evidence must be reviewed in order'
    );
  });

  it('rechecks a growing last caption before a hosted task takes ownership', () => {
    const entries = [entry('Two tacos. One without')];
    const captured = review(entries).inputSpan!;
    assert(spanIsCurrent(captured, entries, true));
    entries[0].text += ' cheese.';
    assert.equal(spanIsCurrent(captured, entries, true), false);
    assert(spanIsCurrent(review(entries).inputSpan!, entries, true));
    const long = [entry('x'.repeat(6100))];
    assert(spanIsCurrent(review(long).inputSpan!, long, true));
  });

  it('allows appended narration without invalidating the captured request', () => {
    const entries = [entry('Get the weather for Monroe.')];
    const record = review(entries);
    entries[0].text += ' I went walking yesterday.';
    assert(spanIsCurrent(record.inputSpan!, entries));
    consumeReviewSpan(record, entries, record.inputSpan!.text.length);

    assert.equal(nextReviewSpan(entries, [record])?.text, ' I went walking yesterday.');
  });

  it('keeps the unconsumed correction ahead of a long story and later messages', () => {
    const request = 'Get the weather.';
    const entries = [entry(request + ' Actually, Toledo. ' + 'A long story. '.repeat(1000)), entry('Another message', 'last')];
    const record = review(entries);
    consumeReviewSpan(record, entries, request.length);
    const next = nextReviewSpan(entries, [record]);
    assert(next?.text.startsWith(' Actually, Toledo.'));

    assert.equal(next?.entryId, 'entry');

    assert(next.text.length <= 6000);
  });

  it('revisits replaced transcription instead of carrying a stale consumed prefix forward', () => {
    const entries = [entry('Check Monroe.')];
    const record = review(entries);
    consumeReviewSpan(record, entries, entries[0].text.length);
    entries[0].text = 'Check Toledo.';

    assert.equal(spanIsCurrent(record.inputSpan!, entries), false);
    assert.equal(nextReviewSpan(entries, [record])?.start, 0);
  });

  it('recovers consumed spans from persisted records without replaying earlier input', () => {
    const entries = [entry('First. Second.')];
    const first = review(entries);
    consumeReviewSpan(first, entries, 7);
    const second = review(entries, [first]);
    consumeReviewSpan(second, entries, 7);

    assert.equal(nextReviewSpan(entries, JSON.parse(JSON.stringify([first, second]))), undefined);
  });
});
