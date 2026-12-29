import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CodeClient,
  BrowserPacket,
  BrowserTarget,
  SharedBrowserView,
} from '@gaia-framework/code-preview-client';
import { forgetShare } from './chrome';

// Preserve typing and wheel bursts only within one observed page. Route
// changes, clicks and handoffs are barriers until the next frame arrives.
const buffered = new Set(['text', 'key', 'scroll']);
const priority = new Set(['takeover', 'close']);

const fault = (status?: number) => {
  switch (status) {
    case 401:
      return 'Reconnect to GAIA Code to use this browser.';
    case 403:
      return 'Check browser permission and the approved destination.';
    case 409:
      return 'The page or controller changed. Refresh before continuing.';
    case 410:
      return 'This browser ended. Check the last action before opening a new session.';
    case 422:
      return 'That control is unavailable. Refresh the view and choose a supported action.';
    case 429:
      return 'The browser is busy. Try again in a moment.';
    case 502:
      return 'The site could not load. Check the address and network policy.';
    default:
      return 'Browser unavailable. Refresh to verify the last action.';
  }
};

export function useBrowser(api: CodeClient, task: string) {
  const [targets, setTargets] = useState<BrowserTarget[]>();
  const [session, setSession] = useState<SharedBrowserView>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const enqueue = useRef<(cmd: BrowserPacket) => boolean>(() => false);

  useEffect(() => {
    const abort = new AbortController();
    let frame: SharedBrowserView | undefined;
    let pending = '';
    let halted = false;
    let timer: ReturnType<typeof setTimeout>;
    const queue: BrowserPacket[] = [];
    setTargets(undefined);
    setSession(undefined);
    setError('');

    function schedule() {
      clearTimeout(timer);
      if (abort.signal.aborted || pending || halted || !frame || document.hidden) return;
      timer = setTimeout(() => enqueue.current({ op: 'read' }), 1400);
    }

    function handleFailure(cmd: BrowserPacket, status?: number) {
      const stop = queue.find((item) => item.op === 'close');
      queue.length = 0;
      if (stop) queue.push(stop);
      halted = true;
      setError(fault(status));
      if (status === 401 || status === 403) {
        setTargets(undefined);
      } else if (status === 404 || status === 410 || (status === 409 && cmd.op === 'open')) {
        const stale = frame?.targetId ?? cmd.targetId;
        setTargets((items) => forgetShare(items, stale));
      }
      if ([401, 403, 404, 410].includes(status ?? 0)) {
        frame = undefined;
        setSession(undefined);
      }
    }

    async function drain() {
      if (pending || abort.signal.aborted) return;
      const cmd = queue.shift();
      if (!cmd) return schedule();
      if (cmd.id && cmd.op !== 'close' && (cmd.id !== frame?.id || cmd.version !== frame.version)) {
        queue.length = 0;
        setBusy('');
        setError(fault(409));
        halted = true;
        return;
      }
      pending = cmd.op;
      if (cmd.op !== 'read') setBusy(cmd.op);
      try {
        const result = await api.browser(task, cmd, abort.signal);
        if (abort.signal.aborted) return;
        if ('targets' in result) {
          setTargets(result.targets);
          frame = result.session;
        } else if ('closed' in result) {
          const used = frame?.targetId;
          setTargets((items) => forgetShare(items, used));
          frame = undefined;
          queue.length = 0;
        } else {
          frame = result;
        }
        halted = false;
        setError('');
        setSession(frame);
      } catch (err) {
        if (abort.signal.aborted) return;
        handleFailure(cmd, (err as { status?: number }).status);
      } finally {
        pending = '';
        if (!abort.signal.aborted) {
          if (!queue.length) setBusy('');
          void drain();
        }
      }
    }

    function canBuffer(cmd: BrowserPacket) {
      const last = queue.at(-1)?.op ?? pending;
      return queue.length < 12 && (!last || last === 'read' || (buffered.has(last) && buffered.has(cmd.op)));
    }

    enqueue.current = (cmd) => {
      if (abort.signal.aborted || pending === 'close' || queue[0]?.op === 'close') return false;
      if (cmd.op === 'list') halted = false;
      else if (halted && cmd.op !== 'close') return false;
      if (priority.has(cmd.op)) queue.length = 0;
      else if (!canBuffer(cmd)) return false;
      if (!['list', 'open'].includes(cmd.op)) {
        if (!frame || (cmd.op !== 'read' && !frame.actions.includes(cmd.op))) return false;
        cmd = { ...cmd, id: frame.id, version: frame.version };
      }
      clearTimeout(timer);
      if (cmd.op !== 'read') setBusy(cmd.op);
      queue.push(cmd);
      void drain();
      return true;
    };
    enqueue.current({ op: 'list' });
    document.addEventListener('visibilitychange', schedule);
    return () => {
      abort.abort();
      queue.length = 0;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [api, task]);
  const send = useCallback((packet: BrowserPacket) => enqueue.current(packet), []);
  return { targets, session, error, busy, send };
}
