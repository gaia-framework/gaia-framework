import { createHash } from 'node:crypto';
import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';

type Span = NonNullable<VoiceDelegationRecord['inputSpan']>;

const hash = (text: string) => createHash('sha256').update(text).digest('hex');

const MAX_REVIEW_CHARACTERS = 6_000;

export function userEvidenceFingerprint(entries: readonly VoiceTranscriptEntry[]): string {
  return hash(JSON.stringify(entries.filter(entry => entry.speaker === 'user').map(entry => [entry.id, entry.text])));
}

export function captureAdmissionEvidence(entries: readonly VoiceTranscriptEntry[]): NonNullable<VoiceDelegationRecord['admissionEvidence']> {
  return entries.filter(entry => entry.speaker === 'user').map(entry => ({ entryId: entry.id, characters: entry.text.length, prefixHash: hash(entry.text) }));
}

export function admissionEntries(
  entries: readonly VoiceTranscriptEntry[],
  evidence: NonNullable<VoiceDelegationRecord['admissionEvidence']>
) {
  // A revised or evicted prefix invalidates the captured handoff as a whole.
  // Never drain a suffix after silently dropping its original instruction.
  if (evidence.some(captured => {
    const entry = entries.find(value => value.id === captured.entryId);

    return !entry || hash(entry.text.slice(0, captured.characters)) !== captured.prefixHash;
  }))
    return [];

  return entries.flatMap(entry => {
    const captured = evidence.find(value => value.entryId === entry.id);
    const text = captured ? entry.text.slice(0, captured.characters) : '';

    return captured && hash(text) === captured.prefixHash ? [{ ...entry, text }] : [];
  });
}

/** Source-integrity comparisons only; meaning is interpreted by VoiceTaskIntentResolver. */
export function spanIsCurrent(span: Span, entries: readonly VoiceTranscriptEntry[], requireCompleteCaption = false): boolean {
  const parts = span.parts ?? [span];

  return parts.every((part, index) => {
    const entry = entries.find(candidate => candidate.id === part.entryId);

    return !!entry && hash(entry.text.slice(0, part.start)) === part.prefixHash
      && entry.text.slice(part.start, part.start + part.text.length) === part.text
      && (entry.text.length === part.start + part.text.length || index === parts.length - 1
        && (!requireCompleteCaption || span.text.length >= MAX_REVIEW_CHARACTERS));
  });
}

export function nextReviewSpan(
  entries: readonly VoiceTranscriptEntry[],
  records: readonly VoiceDelegationRecord[],
  scope?: VoiceDelegationRecord['reviewScope']
): Span | undefined {
  const parts: NonNullable<Span['parts']> = [];
  let remaining = MAX_REVIEW_CHARACTERS;

  for (const entry of entries.filter(value => value.speaker === 'user')) {
    let start = 0;

    for (const record of records) {
      if ((scope === 'delegated_request' || scope === 'delegated_continuation')
        && record.reviewScope === 'existing_work' && !record.consumedForIntake)
        continue;
      if (scope === 'delegated_request' && record.reviewScope === 'delegated_continuation' && !record.consumedForIntake)
        continue;

      if (record.consumedSpans) {
        for (const consumed of record.consumedSpans.filter(span => span.entryId === entry.id)) {
          const end = consumed.start + consumed.characters;

          if (end > start && hash(entry.text.slice(0, end)) === consumed.prefixHash)
            start = end;
        }

        continue;
      }

      if (record.inputSpan?.entryId !== entry.id || !record.consumedCharacters || !record.consumedPrefixHash)
        continue;

      const end = record.inputSpan.start + record.consumedCharacters;

      if (end > start && hash(entry.text.slice(0, end)) === record.consumedPrefixHash)
        start = end;
    }

    if (start >= entry.text.length)
      continue;

    const text = entry.text.slice(start, start + remaining - (parts.length ? 1 : 0));

    if (!text)
      break;

    remaining -= text.length + (parts.length ? 1 : 0);
    parts.push({
      entryId: entry.id,
      messageId: entry.messageId,
      start,
      text,
      prefixHash: hash(entry.text.slice(0, start)),
      endMs: entry.endMs
    });

    if (remaining <= 1)
      break;
  }

  return parts.length ? { ...parts[0], text: parts.map(part => part.text).join('\n'), ...(parts.length > 1 ? { parts } : {}) } : undefined;
}

export function consumeReviewSpan(
  record: VoiceDelegationRecord,
  entries: readonly VoiceTranscriptEntry[],
  characters: number
): void {
  const span = record.inputSpan;

  if (!span)
    return;
  if (!Number.isInteger(characters) || characters < 1 || characters > span.text.length)
    throw new Error('Invalid consumed voice span');
  if (!spanIsCurrent(span, entries))
    throw new Error('Voice evidence changed');

  record.consumedCharacters = characters;
  record.consumedSpans = [];
  let remaining = characters;

  for (const part of span.parts ?? [span]) {
    const count = Math.min(remaining, part.text.length);

    if (count <= 0)
      break;

    const entry = entries.find(candidate => candidate.id === part.entryId)!;
    record.consumedSpans.push({
      entryId: part.entryId,
      start: part.start,
      characters: count,
      prefixHash: hash(entry.text.slice(0, part.start + count))
    });
    remaining -= count + 1;
  }

  record.consumedPrefixHash = record.consumedSpans[0]?.prefixHash;
}
