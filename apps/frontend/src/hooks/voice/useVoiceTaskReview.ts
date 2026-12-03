import { placeSavedVoiceMessage } from '../../utils/voice/placeSavedVoiceMessage';
import { voiceTiming } from '../../utils/voice/voiceTiming';
import { useEffect, useReducer, useRef } from 'react';
import { useServices } from '../useServices';
import { VoiceTaskReview } from '../../services/voice/VoiceTaskReview';
import { useMessages } from '../useMessages';
import type { ChatMessage } from '../../types';

export function useVoiceTaskReview(runId: string, conversationId: string) {
  const { runChatService } = useServices();
  const { setMessages } = useMessages();
  const review = useRef<VoiceTaskReview | undefined>(undefined);
  const [, render] = useReducer(value => value + 1, 0);
  const state = review.current?.state;
  const result = state?.result?.message;
  useEffect(() => {
    if (state)
      voiceTiming('react.task.state_committed', { runId });
  }, [state, runId]);
  useEffect(() => {
    if (state?.run.id !== runId || state.run.conversationId !== conversationId)
      return;
    if (!result?.id || (result.conversationId && result.conversationId !== conversationId))
      return;

    const message: ChatMessage = {
      ...result,
      runId,
      role: result.role ?? 'assistant',
      isStreaming: false
    };

    if (message.voice?.kind !== 'task_result')
      return;

    // The dialog and transcript share the persisted result. Closing the dialog or
    // ending the call must not be necessary to hydrate conversation history.
    setMessages(previous => {
      const messages = previous.get(conversationId) ?? [];
      const index = messages.findIndex(item => item.id === message.id);
      const next = [...messages];
      const current = index < 0 ? next.length : index;
      next[current] = index < 0 ? message : { ...messages[index], ...message };

      const moved = placeSavedVoiceMessage(next, current);

      if (!moved && index >= 0 && JSON.stringify(next[index]) === JSON.stringify(messages[index]))
        return previous;

      return new Map(previous).set(conversationId, next);
    });
  }, [state, result, runId, conversationId, setMessages]);
  useEffect(() => {
    const current = new VoiceTaskReview(runChatService, runId, conversationId, render, window.sessionStorage);
    review.current = current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let reading = false;
    let requested = false;

    const poll = async () => {
      if (disposed)
        return;

      if (reading) {
        voiceTiming('react.task.refresh_coalesced', { runId });
        requested = true;

        return;
      }

      clearTimeout(timer);
      reading = true;
      const started = performance.now();
      voiceTiming('react.task.refresh_started', { runId });

      await current.refresh().catch(() => undefined);

      voiceTiming('react.task.refresh_finished', { runId, elapsedMs: performance.now() - started });
      reading = false;

      if (disposed)
        return;

      if (requested) {
        requested = false;
        timer = setTimeout(poll, 250);

        return;
      }
      if (!current.state || ['queued', 'running'].includes(current.state.run.status)) {
        const waiting = current.state?.snapshot.pendingApproval?.status === 'pending'
          || !!current.state?.snapshot.voiceContext;
        timer = setTimeout(poll, waiting || document.hidden ? 30_000 : 2_000);
      }
    };

    const updated = (event: Event) => {
      if ((event as CustomEvent<{ runId: string }>).detail.runId === runId)
        void poll();
    };

    const visible = () => {
      if (!document.hidden)
        void poll();
    };

    window.addEventListener('gaia:voice-task-updated', updated);
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    void poll();

    return () => {
      disposed = true;
      clearTimeout(timer);
      current.dispose();
      window.removeEventListener('gaia:voice-task-updated', updated);
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [runChatService, runId, conversationId]);

  return review.current;
}
