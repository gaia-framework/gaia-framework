import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { config } from '../../config/config';
import { useServices } from '../../hooks/useServices';

type Status = 'checking' | 'ready' | 'offline' | 'changed';

// Cookie sessions are shared across tabs. The SDK drops its cached CSRF token on
// logout, but an open editor can outlive the session that populated the form.
export default function DeskSession({ owner, children }: Readonly<{
  owner: string;
  children: (hidden: boolean, verifyOwner: () => Promise<boolean>) => ReactNode;
}>) {
  const { userService } = useServices();
  const [status, setStatus] = useState<Status>('checking');
  const [opened, setOpened] = useState(false);
  const generation = useRef(0);
  const ended = useRef(false);
  const invalidate = useCallback(() => ++generation.current, []);

  const lock = useCallback(() => {
    ended.current = true;
    invalidate();
    setStatus('changed');
  }, [invalidate]);

  const verifyOwner = useCallback(async () => {
    if (ended.current) return false;
    const current = invalidate();
    try {
      const user = await userService.getMe();
      if (generation.current !== current) return false;
      if (user?.id !== owner) {
        lock();
        return false;
      }
      setOpened(true);
      setStatus('ready');

      return true;
    } catch {
      if (generation.current === current) setStatus('offline');
      return false;
    }
  }, [invalidate, lock, owner, userService]);

  useLayoutEffect(() => {
    let pending: Promise<boolean> | undefined;
    function check() {
      if (ended.current) return;
      if (document.visibilityState !== 'visible') {
        // A check started before the tab was hidden cannot attest to the next visit.
        invalidate();
        pending = undefined;
        setStatus('checking');
        return;
      }
      // The browser normally emits visibilitychange and focus together on return.
      if (pending) return;
      setStatus('checking');
      const request = verifyOwner();
      pending = request;
      void request.finally(() => {
        if (pending === request) pending = undefined;
      });
    }
    const channel = typeof BroadcastChannel === 'undefined' ? undefined
      : new BroadcastChannel('gaia-auth:' + new URL(config.apiBaseUrl, window.location.href).origin + ':gaia-web');
    if (channel) channel.onmessage = event => {
      if (event.data?.type === 'session-ended') lock();
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    check();

    return () => {
      invalidate();
      channel?.close();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [invalidate, lock, verifyOwner]);

  if (status === 'changed') return <main className="desk-page workspace-page-scroll">
    <p role="alert">Your sign-in changed. Reload to open the current account’s desk.</p>
    <button onClick={() => window.location.reload()}>Reload</button>
  </main>;

  return <>
    {status === 'checking' && <output>Checking your session…</output>}
    {status === 'offline' && <main className="desk-page workspace-page-scroll">
      <p role="alert">Couldn’t verify your sign-in. Check your connection to resume your desk.</p>
      <button onClick={() => void verifyOwner()}>Try again</button>
    </main>}
    {opened && children(status !== 'ready', verifyOwner)}
  </>;
}
