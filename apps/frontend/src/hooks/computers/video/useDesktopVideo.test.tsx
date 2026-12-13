import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiClientError, type WorkspaceDesktopLiveKitLease } from '@gaia-framework/browser-sdk';
import type { DesktopVideoClient } from './desktopVideoSupport';
import { useDesktopVideo } from './useDesktopVideo';

const painted = vi.hoisted(() => vi.fn());
vi.mock('./playLiveKitDesktop', () => ({
  playLiveKitDesktop: async (lease: WorkspaceDesktopLiveKitLease, _canvas: HTMLCanvasElement, first: () => void, frame: () => void) => {
    painted();
    frame();
    first();
    await new Promise<void>(resolve => lease.signal.addEventListener('abort', () => resolve(), { once: true }));
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('switches rates, pauses, hides and reconnects using fresh owner-bound grants on a WebRTC-only browser', async () => {
  vi.stubGlobal('RTCPeerConnection', class { });
  vi.stubGlobal('VideoDecoder', undefined);
  // Narrow the overload for this 2D test even when WebGPU types are loaded.
  const canvas: { getContext(id: '2d'): Pick<CanvasRenderingContext2D, 'clearRect'> | null } = HTMLCanvasElement.prototype;
  vi.spyOn(canvas, 'getContext').mockReturnValue({ clearRect: vi.fn() });
  const old = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
  Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', { configurable: true, value: vi.fn() });
  let hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  const leases: WorkspaceDesktopLiveKitLease[] = [];
  const openVideo = vi.fn<NonNullable<DesktopVideoClient['openVideo']>>(async (_id, _view, options) => {
    const control = new AbortController();
    options?.signal?.addEventListener('abort', () => control.abort(), { once: true });
    const lease = {
      signal: control.signal, close: () => control.abort(), grant: {
        type: 'session' as const, url: 'wss://rtc.example', token: 'test', room: 'desk', identity: 'viewer',
        publisherIdentity: 'publisher', trackName: 'desktop' as const, frameRate: options?.frameRate ?? 12, localCursor: !!options?.localCursor,
      }
    };
    leases.push(lease);
    return { provider: 'livekit', lease };
  });
  const view = { viewId: 'view', generation: 2, parentRunId: 'run' };
  const client = { openVideo, inspect: vi.fn() };
  function Viewer() {
    const video = useDesktopVideo(client, 'workspace', view, false, true);
    return <><canvas ref={video.canvas} /><output data-embedded-cursor={video.embeddedCursor}>{video.state}</output>
      <button onClick={() => video.setFrameRate(60)}>60</button>
      <button onClick={() => video.setPaused(!video.paused)}>Pause</button></>;
  }
  const ui = render(<Viewer />);
  try {
    await ui.findByText('live');
    expect(openVideo.mock.calls[0]).toMatchObject(['workspace', view, { frameRate: 30, localCursor: true }]);
    // A busy route or outgoing room can return 503 while the newly selected rate is starting.
    openVideo.mockRejectedValueOnce(new ApiClientError('Temporarily unavailable', { status: 503, code: 'workspace_gui_unavailable' }));
    fireEvent.click(ui.getByText('60'));
    await waitFor(() => expect(leases).toHaveLength(2));
    expect(leases[0].signal.aborted).toBe(true);
    expect(leases[1].grant.frameRate).toBe(60);
    expect(leases[1].grant.localCursor).toBe(true);
    fireEvent.click(ui.getByText('Pause'));
    expect(leases[1].signal.aborted).toBe(true);
    fireEvent.click(ui.getByText('Pause'));
    await waitFor(() => expect(leases).toHaveLength(3));
    act(() => {
      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(leases[2].signal.aborted).toBe(true);
    act(() => {
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(leases).toHaveLength(4));
    await act(async () => { leases[3].close(); });
    await waitFor(() => expect(leases).toHaveLength(5));
    expect(leases[4].signal.aborted).toBe(false);

    // A guest without cursor-free capture paints its pointer into the negotiated stream.
    openVideo.mockRejectedValueOnce(new ApiClientError('Cursor mode unavailable', { status: 409, code: 'desktop_local_cursor_unavailable' }));
    fireEvent.click(ui.getByText('Pause'));
    fireEvent.click(ui.getByText('Pause'));
    await waitFor(() => expect(ui.getByText('live')).toHaveAttribute('data-embedded-cursor', 'true'));
    expect(leases[5].grant.localCursor).toBe(false);

    fireEvent.click(ui.getByText('Pause'));
    fireEvent.click(ui.getByText('Pause'));
    await waitFor(() => expect(ui.getByText('live')).toHaveAttribute('data-embedded-cursor', 'false'));
    expect(leases[6].grant.localCursor).toBe(true);
  } finally {
    ui.unmount();
    if (old) Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', old);
    else Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
  }
  expect(leases.every(lease => lease.signal.aborted)).toBe(true);
});
