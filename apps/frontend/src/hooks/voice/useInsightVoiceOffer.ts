import { onInsightRevocation } from './insightPermissions';
import { UserEventsContext } from '../../contexts/UserEventsContext';
import { useCallback, useContext, useEffect, useRef } from 'react';
import type { InsightsClient, VoiceTranscriptEntry } from '@gaia-framework/browser-sdk';

import { localBriefingVoice, type PendingOffer } from './useBriefingReply';

interface VoiceOfferOptions {
  onOffer?: (offer: PendingOffer) => void;
  onInput?: () => void;
  service?: Pick<InsightsClient, 'voice'>;
  sessionId?: string;
  conversationId?: string;
  last?: Pick<VoiceTranscriptEntry, 'id' | 'sessionId' | 'revision' | 'speaker' | 'partial'>;
  available: boolean;
  isIdle: () => boolean;
}

const offer = 'There is a time-sensitive item in your Insights. Would you like to review it?';
const briefingPrompt = 'I have a short briefing for you. Would you like to hear it?';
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
export function useInsightVoiceOffer({
  service,
  conversationId,
  sessionId,
  last,
  available,
  isIdle,
  onOffer,
  onInput,
}: VoiceOfferOptions) {
  const events = useContext(UserEventsContext);
  const recent = useRef({ sessionId: '', next: 0 });
  const activity = useRef<(() => void) | undefined>(undefined);
  const observeInput = useCallback(
    (pcm: Uint8Array) => {
      if (!hasSignal(pcm)) return;
      activity.current?.();
      onInput?.();
    },
    [onInput],
  );
  // Captions remain partial while the call is open. A new revision restarts the idle window.
  const turn =
    last?.speaker === 'assistant' && last.sessionId === sessionId ? last.id + ':' + last.revision : undefined;

  useEffect(() => {
    const speech = window.speechSynthesis;
    if (!available || !turn || !service || !conversationId || !sessionId || !speech) return;
    if (recent.current.sessionId === sessionId && Date.now() < recent.current.next) return;

    const abort = new AbortController();
    const ready = () =>
      !abort.signal.aborted && document.visibilityState === 'visible' && document.hasFocus() && isIdle();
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
    const unsubscribe = onInsightRevocation(events, interrupt);

    const request = async () => {
      asked = true;
      recent.current = { sessionId, next: Date.now() + intervalMs };
      try {
        const send = (enableBriefing: boolean) =>
          service.voice(
            { conversationId, sessionId, ...(enableBriefing && { briefing: true }) },
            { signal: abort.signal },
          );
        const expires = Date.now() + 60000;
        const capable = !!onOffer && !!localBriefingVoice();
        const result = await send(capable).catch((err) => {
          if (capable && ready() && (err?.status === 400 || err?.response?.status === 400))
            return send(false);
          throw err;
        });
        if (!ready() || speech.speaking || speech.pending) return;
        const { offerId, count } = result;
        const pending =
          capable &&
          result.announcement === briefingPrompt &&
          offerId &&
          typeof count === 'number' &&
          Number.isInteger(count) &&
          count > 0 &&
          count <= 5
            ? { offerId, count, expires }
            : undefined;
        if (!pending && result.announcement !== offer) return;
        const sentence = new SpeechSynthesisUtterance(pending ? briefingPrompt : offer);
        if (pending) {
          const voice = localBriefingVoice();
          if (!voice) return;
          sentence.voice = voice;
          sentence.lang = voice.lang;
        }
        sentence.onerror = () => {
          ownSpeech = false;
        };
        sentence.onend = () => {
          ownSpeech = false;
          if (pending && ready()) onOffer?.(pending);
        };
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
      if (!asked && !speech.speaking && !speech.pending && Date.now() - quietSince >= silenceMs)
        void request();
    }, 200);
    document.addEventListener('visibilitychange', interrupt);
    window.addEventListener('blur', interrupt);

    return () => {
      stop();
      unsubscribe?.();
      activity.current = undefined;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', interrupt);
      window.removeEventListener('blur', interrupt);
    };
  }, [service, conversationId, sessionId, turn, available, isIdle, onOffer, events]);

  return observeInput;
}
