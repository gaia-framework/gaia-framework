import { useCallback, useEffect, useRef } from 'react';
import type { InsightsClient, VoiceTranscriptEntry } from '@gaia-framework/browser-sdk';

interface VoiceOfferOptions {
  service?: Pick<InsightsClient, 'voice'>;
  sessionId?: string;
  conversationId?: string;
  last?: Pick<VoiceTranscriptEntry, 'id' | 'sessionId' | 'revision' | 'speaker' | 'partial'>;
  available: boolean;
  isIdle: () => boolean;
}

const offer = 'There is a time-sensitive item in your Insights. Would you like to review it?';
const silenceMs = 5_000;
const intervalMs = 90_000;

function hasSignal(pcm: Uint8Array): boolean {
  const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  for (let index = 0; index + 1 < samples.byteLength; index += 2) {
    if (Math.abs(samples.getInt16(index, true)) > 1_000) return true;
  }

  return false;
}

/** The server verifies opt-in, Fresh status, the active owner and the delivery lease on every offer. */
export function useInsightVoiceOffer({ service, conversationId, sessionId, last, available, isIdle }: VoiceOfferOptions) {
  const recent = useRef({ sessionId: '', next: 0 });
  const activity = useRef<(() => void) | undefined>(undefined);
  const observeInput = useCallback((pcm: Uint8Array) => {
    if (activity.current && hasSignal(pcm)) activity.current();
  }, []);
  // Captions remain partial while the call is open. A new revision restarts the idle window.
  const turn = last?.speaker === 'assistant' && last.sessionId === sessionId
    ? last.id + ':' + last.revision
    : undefined;

  useEffect(() => {
    const speech = window.speechSynthesis;
    if (!available || !turn || !service || !conversationId || !sessionId || !speech) return;
    if (recent.current.sessionId === sessionId && Date.now() < recent.current.next) return;

    const abort = new AbortController();
    const ready = () => !abort.signal.aborted && document.visibilityState === 'visible' && document.hasFocus() && isIdle();
    let ownSpeech = false;
    let quietSince = Date.now();
    let asked = false;
    const stop = () => {
      abort.abort();
      if (ownSpeech) speech.cancel();
      ownSpeech = false;
    };

    const interrupt = () => {
      quietSince = Date.now();
      if (asked) stop();
    };
    activity.current = interrupt;

    const request = async () => {
      asked = true;
      recent.current = { sessionId, next: Date.now() + intervalMs };
      try {
        const result = await service.voice({ conversationId, sessionId }, { signal: abort.signal });
        if (!ready() || result.announcement !== offer || speech.speaking || speech.pending) return;

        const sentence = new SpeechSynthesisUtterance(offer);
        sentence.onend = sentence.onerror = () => { ownSpeech = false; };
        ownSpeech = true;
        speech.speak(sentence);
      } catch {
        // Delivery is optional. The item stays in the inbox on older servers or interrupted calls.
        ownSpeech = false;
      }
    };

    const timer = window.setInterval(() => {
      if (!ready()) {
        interrupt();

        return;
      }
      if (!asked && !speech.speaking && !speech.pending && Date.now() - quietSince >= silenceMs) void request();
    }, 200);
    document.addEventListener('visibilitychange', interrupt);
    window.addEventListener('blur', interrupt);

    return () => {
      stop();
      activity.current = undefined;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', interrupt);
      window.removeEventListener('blur', interrupt);
    };
  }, [service, conversationId, sessionId, turn, available, isIdle]);

  return observeInput;
}
