import { onInsightRevocation } from './insightPermissions';
import { UserEventsContext } from '../../contexts/UserEventsContext';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { InsightsClient, VoiceTranscriptEntry } from '@gaia-framework/browser-sdk';

interface Session {
  service?: Pick<InsightsClient, 'voice'>;
  sessionId?: string;
  conversationId?: string;
  available: boolean;
  isIdle: () => boolean;
}
export interface PendingOffer {
  offerId: string;
  count: number;
  expires: number;
}
interface ReplyState extends PendingOffer {
  sessionId: string;
  conversationId: string;
  controller: AbortController;
  phase: 'waiting' | 'caller' | 'settling' | 'answering' | 'speaking';
  heardAt?: number;
  entry?: string;
  boundary?: string;
  words?: string;
  quietSince?: number;
}

const ready = () => document.visibilityState === 'visible' && document.hasFocus();
const accepts =
  /^(?:(?:yes|yeah)[, ]+go ahead|(?:please )?(?:read|play|give me) (?:my |the |your )?(?:short )?briefing)(?: please)?[.!]?$/i;

/** The browser's default voice may send text to a remote synthesis service. */
export function localBriefingVoice(): SpeechSynthesisVoice | undefined {
  try {
    const voices = window.speechSynthesis.getVoices().filter((voice) => voice.localService === true);
    const locale = navigator.language.toLowerCase();
    const language = locale.split('-')[0];
    return (
      voices.find((voice) => voice.lang.toLowerCase() === locale) ??
      voices.find((voice) => voice.lang.toLowerCase().split('-')[0] === language) ??
      voices.find((voice) => voice.default) ??
      voices[0]
    );
  } catch {
    return undefined;
  }
}

export function useBriefingReply({ service, sessionId, conversationId, available, isIdle }: Session) {
  const state = useRef<ReplyState | undefined>(undefined);
  const [pending, setPending] = useState<PendingOffer>();
  const stop = useCallback(() => {
    const current = state.current;
    state.current = undefined;
    current?.controller.abort();
    if (current?.phase === 'speaking') window.speechSynthesis?.cancel();
    setPending(undefined);
  }, []);
  const events = useContext(UserEventsContext);
  useEffect(() => onInsightRevocation(events, stop), [events, stop]);
  const offer = useCallback(
    (next: PendingOffer) => {
      if (!sessionId || !conversationId || !ready() || !isIdle() || Date.now() >= next.expires) return;
      state.current = {
        ...next,
        sessionId,
        conversationId,
        controller: new AbortController(),
        phase: 'waiting',
      };
      setPending(next);
    },
    [sessionId, conversationId, isIdle],
  );
  const input = useCallback(() => {
    const s = state.current;
    if (!s) return;
    if (s.phase === 'waiting' || s.phase === 'caller') s.heardAt = Date.now();
    else stop();
  }, [stop]);

  const answer = useCallback(
    async (answer: 'accept' | 'decline') => {
      const s = state.current;
      if (
        !s ||
        !service ||
        !sessionId ||
        !conversationId ||
        !available ||
        s.sessionId !== sessionId ||
        s.conversationId !== conversationId
      )
        return;
      if (s.phase === 'answering' || s.phase === 'speaking') return;
      const safe = () =>
        state.current === s &&
        ready() &&
        isIdle() &&
        s.expires > Date.now() &&
        !window.speechSynthesis.speaking &&
        !window.speechSynthesis.pending;
      if (answer === 'accept' && (!localBriefingVoice() || !safe())) return stop();
      s.phase = 'answering';
      setPending(undefined);
      try {
        const result = await service.voice(
          { conversationId, sessionId, offerId: s.offerId, answer },
          { signal: s.controller.signal },
        );
        if (state.current !== s) return;
        const text = result.briefing;
        if (
          answer !== 'accept' ||
          !safe() ||
          result.announcement !== null ||
          typeof text !== 'string' ||
          !text.trim() ||
          text.length > 1200
        )
          return stop();
        // The voice list can change while the answer is in flight.
        const voice = localBriefingVoice();
        if (!voice) return stop();
        const speech = new SpeechSynthesisUtterance(text);
        speech.voice = voice;
        speech.lang = voice.lang;
        speech.onend = speech.onerror = () => {
          if (state.current === s) {
            state.current = undefined;
            setPending(undefined);
          }
        };
        s.phase = 'speaking';
        window.speechSynthesis.speak(speech);
      } catch {
        if (state.current === s) stop();
      }
    },
    [available, conversationId, isIdle, service, sessionId, stop],
  );

  const caption = useCallback(
    (
      {
        speaker,
        id,
        text,
        sessionId: call,
      }: Pick<VoiceTranscriptEntry, 'speaker' | 'id' | 'text' | 'sessionId'>,
      isNew: boolean,
      live: boolean,
    ) => {
      const s = state.current;
      if (!s || !id || call !== s.sessionId) return;
      if (!live || (speaker === 'user' && !s.entry && !isNew)) return stop();
      if (s.phase === 'answering' || s.phase === 'speaking') return stop();
      if (speaker === 'user') {
        if (!s.heardAt || (s.entry && s.entry !== id)) return stop();
        const words = text?.trim();
        // The provider may send the assistant's first caption before the
        // caller's last fragment. Only a continuation of the same live entry
        // can finish that phrase. Replacements and new speech invalidate it.
        if (s.words && !words?.startsWith(s.words)) return stop();
        s.entry = id;
        s.words = words;
        if (s.phase !== 'settling') s.phase = 'caller';
        s.quietSince = undefined;
      } else if (speaker === 'assistant') {
        // A reply to a different assistant prompt cannot authorize this briefing.
        if (s.phase === 'waiting') return stop();
        if (s.boundary ? s.boundary !== id : !isNew) return stop();
        s.boundary = id;
        s.phase = 'settling';
        s.quietSince = undefined;
      }
    },
    [stop],
  );

  useEffect(() => {
    if (!available) return stop();
    const timer = window.setInterval(() => {
      const s = state.current;
      if (!s) return;
      if (
        !ready() ||
        (s.phase !== 'speaking' && s.expires <= Date.now()) ||
        s.sessionId !== sessionId ||
        s.conversationId !== conversationId
      )
        return stop();
      if (s.phase === 'speaking' && !isIdle()) return stop();
      if (s.phase !== 'settling') return;
      if (!isIdle()) {
        s.quietSince = undefined;
        return;
      }
      s.quietSince ??= performance.now();
      if (performance.now() - s.quietSince < 2000) return;
      if (!s.words || !accepts.test(s.words)) return stop();
      void answer('accept');
    }, 150);
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', stop);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', stop);
      stop();
    };
  }, [answer, available, isIdle, sessionId, conversationId, stop]);
  return { offer, input, pending, answer, caption };
}
