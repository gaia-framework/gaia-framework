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
    // Recheck already displayed questions too, including ones resolved on a second device.
    for (const value of voiceRequestPresentation.getSnapshot()) {
      if (value.conversationId === conversationId && value.request.question &&
        ['awaiting_clarification', 'needs_attention'].includes(value.request.state)) sessions.add(value.sessionId);
    }


    const discover = async () => {
      let before: string | undefined;

      do {
        const page = await realtimeService.listVoiceSessions(conversationId, before, abort.signal, true);

        if (abort.signal.aborted)
          return;

        for (const session of page.sessions)
          if (session.conversationId === conversationId)
            sessions.add(session.sessionId);

        before = page.nextCursor;
      } while (before && !abort.signal.aborted);
    };

    const pending = new Set<string>();
    const load = async (ids: string[]) => {
      // Bound simultaneous reads on older accounts. A single outstanding
      // clarification must not re-poll every completed call in the chat.
      const read = async (sessionId: string) => {
        try {
          const state = await realtimeService.getVoiceSession(sessionId, abort.signal);

          if (abort.signal.aborted || state.session.conversationId !== conversationId)
            return;

          voiceRequestPresentation.update(conversationId, sessionId, state.pendingRequests ?? []);
          if (state.pendingRequests?.some(request => request.question
            && ['awaiting_clarification', 'needs_attention'].includes(request.state))) pending.add(sessionId);
          else pending.delete(sessionId);
        } catch { /* Existing call activity exposes connection errors; saved history remains usable. */ }
      };

      for (let i = 0; i < ids.length && !abort.signal.aborted; i += 4) {
        await Promise.all(ids.slice(i, i + 4).map(read));
      }
      if (pending.size && !abort.signal.aborted)
        timer = setTimeout(() => void load([...pending]), 2000);
    };

    void discover().catch(() => { /* Caption-linked calls still recover when discovery is unavailable. */ })
      .then(() => {
        if (!abort.signal.aborted)
          return load([...sessions]);
      });

    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [conversationId, sessionKey, refresh, realtimeService]);
  const requests = useMemo(() => snapshot.filter(value => value.conversationId === conversationId), [snapshot, conversationId]);

  return { requests, refresh: () => setRefresh(value => value + 1) };
}
