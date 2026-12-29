import { useEffect, useRef, useState } from 'react';
import { ApiClientError, type WorkspaceDesktopVideo, type WorkspaceGuiView } from '@gaia-framework/browser-sdk';
import { playDesktopVideo } from './playDesktopVideo';
import { playLiveKitDesktop } from './playLiveKitDesktop';
import { canOpenDesktopVideo, canPlayLiveKitDesktop, type DesktopVideoClient } from './desktopVideoSupport';

type DesktopFrameRate = 12 | 30 | 60;

async function openSubscription(client: DesktopVideoClient, workspace: string, view: WorkspaceGuiView,
  options: { signal: AbortSignal; frameRate: DesktopFrameRate; localCursor?: boolean }): Promise<WorkspaceDesktopVideo> {
  const open = async (): Promise<WorkspaceDesktopVideo> => client.openVideo
    ? client.openVideo(workspace, view, options)
    : { provider: 'https', stream: await client.video!(workspace, view, options) };
  try {
    return await open();
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.status !== 401) throw error;
    // A safe inspection can renew the session; only the read-only subscription is retried.
    await client.inspect(workspace, view, options);
    options.signal.throwIfAborted();
    return open();
  }
}

function fallbackForVideoError(error: unknown, frameRate: DesktopFrameRate, localCursor: boolean,
  hasPainted: boolean, failures: number) {
  if (!(error instanceof ApiClientError)) return;
  const failedStartup = !hasPainted && failures >= 2 && error.status === 503;
  if (localCursor && (error.code === 'desktop_local_cursor_unavailable' || failedStartup)) return 'guestCursor';
  if (frameRate === 60 && error.code === 'desktop_frame_rate_unavailable') return 30;
  if (frameRate === 30 && !hasPainted && (error.code === 'desktop_frame_rate_unavailable'
    || (failedStartup && error.code === 'workspace_gui_unavailable'))) return 12;
}

async function playSubscription(subscription: WorkspaceDesktopVideo, target: HTMLCanvasElement,
  request: AbortSignal, lifetime: AbortSignal, frameRate: DesktopFrameRate, painted: () => void, frameReceived: () => void) {
  if (subscription.provider === 'livekit') {
    try {
      if (!canPlayLiveKitDesktop()) return false;
      await playLiveKitDesktop(subscription.lease, target, painted, frameReceived, lifetime);
    } finally { subscription.lease.close(); }
    return true;
  }
  if (typeof VideoDecoder === 'undefined') {
    await subscription.stream.cancel();
    return false;
  }
  await playDesktopVideo(subscription.stream, target, request, painted, frameReceived, frameRate);
  return true;
}

export function useDesktopVideo(client: DesktopVideoClient, workspace: string, view?: WorkspaceGuiView, measure = false,
  localCursor = false, disabled = false, onUnsupported?: () => void) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const paintSequence = useRef(0);
  const [displayedFps, setDisplayedFps] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const [frameRate, setFrameRate] = useState<DesktopFrameRate>(30);
  const [paused, setPaused] = useState(false);
  const [embeddedCursor, setEmbeddedCursor] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [state, setState] = useState<'connecting' | 'live' | 'unavailable' | 'reconnecting'>('connecting');
  const supported = !disabled && canOpenDesktopVideo(client);
  const id = view?.viewId, generation = view?.generation, parent = view?.parentRunId;
  useEffect(() => {
    const target = canvas.current;
    return () => { target?.getContext('2d')?.clearRect(0, 0, target.width, target.height); };
  }, [client, workspace, id, generation, parent]);
  useEffect(() => {
    setDisplayedFps(undefined);
    if (!measure || paused || !visible || state !== 'live' || !id) return;
    let previous = paintSequence.current, frames = 0, request = 0;
    let since: number | undefined;
    const tick = (now: number) => {
      if (since === undefined) since = now;
      else if (previous !== paintSequence.current) frames++;
      previous = paintSequence.current;
      if (now - since >= 1000) {
        setDisplayedFps(Math.round(frames * 1000 / (now - since)));
        since = now;
        frames = 0;
      }
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [measure, paused, visible, state, id, workspace, generation, parent, frameRate]);
  useEffect(() => {
    const online = () => setAttempt(value => value + 1);
    window.addEventListener('online', online);
    const change = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', change);
    return () => {
      document.removeEventListener('visibilitychange', change);
      window.removeEventListener('online', online);
    };
  }, []);
  useEffect(() => {
    const target = canvas.current;
    if (!supported || !target || !id || !generation || !parent || paused || !visible) return;
    const lifetime = new AbortController();
    let requestLocalCursor = localCursor;
    let hasPainted = false, failures = 0, timer: ReturnType<typeof setTimeout>;
    const connect = async () => {
      let denied = false;
      const request = new AbortController();
      const cancel = () => request.abort();
      let expiry = setTimeout(cancel, 12000);
      const frameReceived = () => {
        paintSequence.current++;
        clearTimeout(expiry);
        expiry = setTimeout(cancel, 6000);
      };
      lifetime.signal.addEventListener('abort', cancel, { once: true });
      setState(failures ? 'reconnecting' : 'connecting');
      try {
        const view = { viewId: id, generation, parentRunId: parent };
        const options = { signal: request.signal, frameRate, ...(requestLocalCursor && { localCursor: true }) };
        const subscription = await openSubscription(client, workspace, view, options);
        const painted = () => {
          hasPainted = true;
          failures = 0;
          setEmbeddedCursor(!requestLocalCursor);
          setState('live');
        };
        if (!await playSubscription(subscription, target, request.signal, lifetime.signal, frameRate, painted, frameReceived)) {
          onUnsupported?.();
          return;
        }
      } catch (error) {
        if (lifetime.signal.aborted) return;
        const fallback = fallbackForVideoError(error, frameRate, requestLocalCursor, hasPainted, failures);
        if (fallback === 'guestCursor') {
          requestLocalCursor = false;
          timer = setTimeout(() => void connect(), 0);
          return;
        }
        if (fallback !== undefined) {
          setFrameRate(fallback);
          return;
        }
        denied = error instanceof ApiClientError && [400, 401, 403, 404, 409].includes(error.status ?? 0);
      } finally {
        clearTimeout(expiry);
        lifetime.signal.removeEventListener('abort', cancel);
        request.abort();
      }
      if (lifetime.signal.aborted) return;
      target.getContext('2d')?.clearRect(0, 0, target.width, target.height);
      failures++;
      if (denied || (!hasPainted && failures > 3)) {
        setState('unavailable');
        return;
      }
      setState('reconnecting');
      timer = setTimeout(() => void connect(), Math.min(8000, 125 * 2 ** Math.min(failures - 1, 6)));
    };
    void connect();
    return () => {
      lifetime.abort();
      clearTimeout(timer);
    };
  }, [client, workspace, id, generation, parent, supported, paused, visible, attempt, frameRate, localCursor, onUnsupported]);

  return { canvas, displayedFps, embeddedCursor, supported, frameRate, setFrameRate, paused, setPaused, state, visible, retry: () => setAttempt(value => value + 1) };
}
