import { describe, expect, it } from 'vitest';
import { reconcileTranscript } from './useLiveTranscription';
import type { LiveTranscriptionEvent } from '@gaia-framework/browser-sdk';

describe('transcription reconciliation', () => {
  const event = (value: object) => ({ sessionId: 'test', sequence: 1, ...value }) as LiveTranscriptionEvent;
  it('replaces partial text with final text without duplication', () => {
    let items = reconcileTranscript([], event({ type: 'transcription.partial', itemId: 'a', text: 'hel' }));
    items = reconcileTranscript(items, event({ type: 'transcription.final', itemId: 'a', text: 'hello' }));
    items = reconcileTranscript(items, event({ type: 'transcription.partial', itemId: 'a', text: 'hello again' }));
    expect(items).toEqual([{ id: 'a', previous: undefined, text: 'hello', final: true }]);
  });
  it('reorders final-before-commit and out-of-order completions by committed identity', () => {
    let items = reconcileTranscript([], event({ type: 'transcription.final', itemId: 'b', text: 'second' }));
    items = reconcileTranscript(items, event({ type: 'transcription.committed', itemId: 'b', previousItemId: 'a' }));
    items = reconcileTranscript(items, event({ type: 'transcription.committed', itemId: 'a', previousItemId: null }));
    items = reconcileTranscript(items, event({ type: 'transcription.final', itemId: 'a', text: 'first' }));
    expect(items.map(item => item.text)).toEqual(['first', 'second']);
  });
});
