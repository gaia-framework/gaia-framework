import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { MessageService } from '../../services/MessageService';
import type { ChatMessage } from '../../types';

type Page = Awaited<ReturnType<MessageService['getPage']>>;
type Direction = 'before' | 'after' | 'initial';

interface WindowOptions {
  id?: string;
  target?: string;
  origin?: string;
  answer?: string;
  revision?: number | null;
  hasUnread?: boolean;
  service: MessageService;
  container: RefObject<HTMLDivElement | null>;
  updateLatest: (messages: ChatMessage[], through?: number) => void;
  discardLatest?: (id: string) => void;
  acknowledge: (through: number) => void;
}

function verifySource(page: Page, id: string, target: string) {
  if (!page.messages.some(row => row.id === target && (!row.conversationId || row.conversationId === id))) {
    throw Object.assign(new Error(), { status: 404 });
  }
}

function captureAnchor(container: HTMLElement | null) {
  if (!container) return;
  const top = container.getBoundingClientRect().top;
  const row = Array.from(container.querySelectorAll<HTMLElement>('[data-message-id]'))
    .find(element => element.getBoundingClientRect().bottom > top);
  if (!row) return;
  const position = row.getBoundingClientRect().top;
  return () => {
    if (row.isConnected) container.scrollTop += row.getBoundingClientRect().top - position;
  };
}

function appendPage(current: Page[], page: Page, direction: Direction) {
  if (direction === 'before') return [page, ...current].slice(0, 3);
  if (direction === 'after') return [...current, page].slice(-3);
  return [page];
}

// The viewport and the live tail have separate lifetimes. A background Run may
// finish while reading old messages without replacing the reader's selection.
export function useConversationWindow(options: WindowOptions) {
  const { id, target, origin, answer, revision, service, container } = options;
  const key = JSON.stringify([id, target, origin, answer]);
  const [result, setResult] = useState<{ key: string; pages: Page[]; service: MessageService }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [following, setFollowing] = useState(true);
  const ticket = useRef(0);
  const invalidateRequests = useCallback(() => { ticket.current++; }, []);
  const tailRefresh = useRef<number | undefined>(undefined);
  const lastRefresh = useRef<number | null | undefined>(undefined);
  const [unavailable, setUnavailable] = useState(false);
  const restore = useRef<(() => void) | undefined>(undefined);
  const pages = useMemo(() => result?.key === key && service === result.service ? result.pages : [], [result, key, service]);
  const last = pages.at(-1);
  const detached = !!id && (unavailable || !!target || !!last && !last.atLatest);
  const before = pages[0]?.olderCursor;
  const after = last?.newerCursor;

  // A citation can be withdrawn while the user is on another device.
  // Revalidate the specific answer, without moving the reader's scroll anchor.
  async function checkSource() {
    if (!id || !target || !origin || !answer) return;
    const preview = await service.getPage(id, {
      aroundMessageId: target, sourceConversationId: origin, answerMessageId: answer, limit: 1,
    });
    verifySource(preview, id, target);
  }

  const revalidate = useEffectEvent(async () => {
    if (document.visibilityState !== 'visible' || !target || !origin || !answer) return;
    const request = ticket.current;
    try {
      await checkSource();
    } catch {
      if (request !== ticket.current) return;
      ticket.current++;
      setUnavailable(true);
      setResult(undefined);
      setBusy(false);
      setError('Unable to verify this source. Reload to check again.');
    }
  });

  useEffect(() => {
    if (!target || !origin || !answer) return;
    const refresh = () => void revalidate();
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [target, origin, answer]);

  async function load(direction: Direction) {
    if (!id) return;
    const request = ++ticket.current;
    if (direction === 'initial') lastRefresh.current = revision;
    tailRefresh.current = direction === 'initial' && last?.atLatest && !target ? request : undefined;
    setError('');
    setBusy(true);
    try {
      if (direction !== 'initial' && origin) {
        await checkSource();
        if (ticket.current !== request) return;
      }
      const cursor = direction === 'before' ? before : after;
      const page = await service.getPage(id, {
        includeIntermediate: true,
        ...(direction === 'initial' ? { aroundMessageId: target, sourceConversationId: origin, answerMessageId: answer } : { [direction]: cursor }),
      });
      if (ticket.current !== request) return;
      if (direction === 'initial' && origin && answer && target) verifySource(page, id, target);
      setUnavailable(false);
      restore.current = direction === 'initial' && following ? undefined : captureAnchor(container.current);
      setResult({ key, pages: appendPage(pages, page, direction), service });
      if (!target && page.atLatest) options.updateLatest(page.messages, page.latestMessageSequence ?? undefined);
    } catch (reason) {
      if (ticket.current !== request) return;
      const status = (reason as { status?: number })?.status;
      const denied = status === 401 || status === 403 || status === 404;
      // A revoked citation does not imply loss of access to the chat itself.
      if (denied && !target) options.discardLatest?.(id);
      if (origin || denied || status === 409) {
        setUnavailable(true);
        setResult(undefined);
      }
      setError(status === 409 ? 'History changed. Reload to continue.'
        : target && status === 404 ? 'The cited message is unavailable.' : 'Could not load messages.');
    } finally {
      if (ticket.current === request) setBusy(false);
    }
  }

  const initial = useEffectEvent(() => void load('initial'));
  useLayoutEffect(() => {
    setResult(undefined);
    setFollowing(true);
    setError('');
    setUnavailable(false);
    lastRefresh.current = undefined;
    setBusy(false);
    restore.current = undefined;
    if (id) initial();
    return invalidateRequests;
  }, [key, id, service, invalidateRequests]);

  useLayoutEffect(() => {
    restore.current?.();
    restore.current = undefined;
  }, [result]);

  const newest = last?.latestMessageSequence ?? 0;
  useEffect(() => {
    if (id && last && following && !detached && !busy && !error && revision !== lastRefresh.current && newest < (revision ?? 0)) initial();
  }, [id, last, following, detached, busy, error, newest, revision]);

  const acknowledge = useEffectEvent(options.acknowledge);
  useEffect(() => {
    if (!id || !newest || detached || !following || !last?.atLatest || busy || error) return;
    const seen = () => {
      if (document.visibilityState === 'visible') acknowledge(newest);
    };
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [id, newest, detached, following, last, busy, error, options.hasUnread]);

  function onScroll() {
    const node = container.current;
    if (!id || !node) return;
    const nearEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 64;
    if (!nearEnd && busy && tailRefresh.current === ticket.current) {
      // The reader scrolled away during a refresh. Preserve the pages they
      // are reading and retry the current revision when they return.
      ticket.current++;
      lastRefresh.current = last?.latestMessageSequence;
      setBusy(false);
    }
    setFollowing(nearEnd);
  }
  function latest() {
    setFollowing(true);
    if (container.current) container.current.scrollTop = container.current.scrollHeight;
    void load('initial');
  }
  return {
    before, after, busy, error, load, latest, onScroll, following: !detached && following,
    history: useMemo(() => detached ? pages.flatMap(p => p.messages) : undefined, [pages, detached]),
    prefix: useMemo(() => detached ? [] : pages.slice(0, -1).flatMap(p => p.messages), [pages, detached]),
  };
}
