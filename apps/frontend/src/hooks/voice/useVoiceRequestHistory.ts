import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useServices } from '../useServices';
import type { ChatMessage } from '../../types';
import { voiceRequestPresentation } from '../../services/voice/VoiceRequestPresentation';

/** Live events and authenticated saved-call recovery share the same revision-ordered projection. */
export function useVoiceRequestHistory(conversationId: string | undefined, messages: ChatMessage[]) {
  const { realtimeService } = useServices();
  const snapshot = useSyncExternalStore(voiceRequestPresentation.subscribe, voiceRequestPresentation.getSnapshot);
  const [refresh, setRefresh] = useState(0);
  const sessionKey = [...new Set(messages.flatMap(message => message.voice?.sessionId ? [message.voice.sessionId] : []))].sort().join(',');
  useEffect(() => {
    if (!conversationId)
      return;

    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const sessions = new Set(sessionKey ? sessionKey.split(',') : []);

    const discover = async () => {
      let before: string | undefined;

      do {
        const page = await realtimeService.listVoiceSessions(conversationId, before, abort.signal);

        if (abort.signal.aborted)
          return;

        for (const session of page.sessions)
          if (session.conversationId === conversationId)
            sessions.add(session.sessionId);

        before = page.nextCursor;
      } while (before && !abort.signal.aborted);
    };

    const load = async () => {
      let pending = false;

      await Promise.all([...sessions].map(async sessionId => {
        try {
          const state = await realtimeService.getVoiceSession(sessionId, abort.signal);

          if (abort.signal.aborted || state.session.conversationId !== conversationId)
            return;

          voiceRequestPresentation.update(conversationId, sessionId, state.pendingRequests ?? []);
          pending ||= !!state.pendingRequests?.some(request => request.question
            && ['awaiting_clarification', 'needs_attention'].includes(request.state));
        } catch { /* Existing call activity exposes connection errors; saved history remains usable. */ }
      }));

      if (pending && !abort.signal.aborted)
        timer = setTimeout(() => void load(), 2000);
    };

    void discover().catch(() => { /* Caption-linked calls still recover when discovery is unavailable. */ })
      .then(() => {
        if (!abort.signal.aborted)
          return load();
      });

    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [conversationId, sessionKey, refresh, realtimeService]);
  const requests = useMemo(() => snapshot.filter(value => value.conversationId === conversationId), [snapshot, conversationId]);

  return { requests, refresh: () => setRefresh(value => value + 1) };
}
