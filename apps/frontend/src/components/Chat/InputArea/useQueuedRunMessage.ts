import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { RunChatService, SendRunChatMessageOptions } from '../../../services/RunChatService';

interface Options {
  scope: string;
  conversationId?: string | null;
  runId?: string;
  waiting: boolean;
  eligible: boolean;
  text: string;
  service: Pick<RunChatService, 'recoverRun'>;
  companion?: Exclude<SendRunChatMessageOptions['companion'], undefined>;
  send: (companion: SendRunChatMessageOptions['companion']) => Promise<void>;
}

export function useQueuedRunMessage({ scope, conversationId, runId, waiting, eligible, text, service, companion, send }: Options) {
  const [queued, setQueued] = useState<Pick<Options, 'scope' | 'text' | 'companion'> & { runId: string }>();
  const pending = useRef(queued);
  const cancel = () => {
    pending.current = undefined;
    setQueued(undefined);
  };
  const deliver = useEffectEvent(async () => {
    if (!queued || pending.current !== queued || waiting || !eligible || scope !== queued.scope || text !== queued.text) return;
    cancel();
    await send(queued.companion);
  });
  const matches = !!queued && eligible && queued.scope === scope && queued.text === text && (!runId || queued.runId === runId);

  useEffect(() => {
    if (!queued) return;
    if (!matches) {
      cancel();
      return;
    }
    if (waiting) return;
    const abort = new AbortController();
    // A disconnect can remove local activity. Only confirmed completion may start the follow-up.
    void service.recoverRun(queued.runId, { signal: abort.signal }).then(result => {
      if (abort.signal.aborted || pending.current !== queued) return;
      if (result.finalStatus === 'completed' && result.run.id === queued.runId && result.run.conversationId === conversationId) {
        return deliver();
      }
      cancel();
    }).catch(() => { if (!abort.signal.aborted && pending.current === queued) cancel(); });
    return () => abort.abort();
  }, [conversationId, matches, queued, service, waiting]);

  const canQueue = waiting && eligible && !!runId && !!text.trim();
  return {
    queued: matches, canQueue, cancel, enqueue: () => {
      if (!canQueue || !runId || pending.current) return;
      const next = { scope, text, runId, companion };
      pending.current = next;
      setQueued(next);
    }
  };
}
