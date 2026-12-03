import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkspaceDesktopLiveKitLease } from '@gaia-framework/browser-sdk';
import { playLiveKitDesktop } from './playLiveKitDesktop';

const state = vi.hoisted(() => ({ makeRoom: vi.fn() }));
vi.mock('livekit-client', () => ({
  Room: class { constructor() { return state.makeRoom(); } },
  RoomEvent: {
    TrackPublished: 'published', TrackSubscribed: 'subscribed', TrackUnsubscribed: 'unsubscribed',
    Reconnecting: 'reconnecting', SignalReconnecting: 'signalReconnecting', Disconnected: 'disconnected'
  },
  Track: { Kind: { Video: 'video' }, Source: { ScreenShare: 'screen_share' } },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const signal = new AbortController();
  const lease: WorkspaceDesktopLiveKitLease = {
    signal: signal.signal, close: () => signal.abort(),
    grant: {
      type: 'session', url: 'wss://sample.example', token: 'fixture', room: 'private', identity: 'owner',
      publisherIdentity: 'publisher', trackName: 'desktop', frameRate: 30, localCursor: false
    }
  };
  const drawImage = vi.fn(), clearRect = vi.fn(), onPaint = vi.fn(), onFrame = vi.fn();
  const canvas = { width: 1280, height: 800, getContext: () => ({ drawImage, clearRect }) } as unknown as HTMLCanvasElement;
  const video = {
    play: vi.fn(async () => { }), cancelVideoFrameCallback: vi.fn(), requestVideoFrameCallback: vi.fn((_frame: () => void) => 1),
    videoWidth: 1280, videoHeight: 800, muted: false, playsInline: false
  };
  vi.spyOn(document, 'createElement').mockReturnValue(video as unknown as HTMLVideoElement);
  const pub = { trackName: 'desktop', kind: 'video', source: 'screen_share', setSubscribed: vi.fn() };
  const participant = { identity: 'publisher', trackPublications: new Map([['video', pub]]) };
  const room = Object.assign(new EventEmitter(), {
    name: 'private', localParticipant: { identity: 'owner' }, connect: vi.fn(async () => { }),
    disconnect: vi.fn(async () => { }), remoteParticipants: new Map([['publisher', participant]])
  });
  state.makeRoom.mockReturnValue(room);
  const track = { kind: 'video', attach: vi.fn(), detach: vi.fn() };

  return {
    run: () => playLiveKitDesktop(lease, canvas, onPaint, onFrame), room, track, participant,
    pub, lease, video, drawImage, clearRect, onPaint, onFrame
  };
}

it('subscribes to just the expected screen and reports actual video frames before marking live', async () => {
  const s = setup(), viewing = s.run();
  await vi.waitFor(() => expect(s.pub.setSubscribed).toHaveBeenCalledWith(true));
  expect(s.room.connect).toHaveBeenCalledWith(s.lease.grant.url, s.lease.grant.token, { autoSubscribe: false });
  const alien = { ...s.participant, identity: 'another-user' };
  s.room.emit('subscribed', s.track, s.pub, alien);
  expect(s.pub.setSubscribed).toHaveBeenLastCalledWith(false);
  s.room.emit('subscribed', s.track, { ...s.pub, source: 'camera' }, s.participant);
  expect(s.track.attach).not.toHaveBeenCalled();
  s.room.emit('subscribed', s.track, s.pub, s.participant);
  expect(s.track.attach).toHaveBeenCalledWith(s.video);
  expect(s.onPaint).not.toHaveBeenCalled();
  const frame = s.video.requestVideoFrameCallback.mock.calls[0][0];
  frame();
  frame();
  expect(s.drawImage).toHaveBeenCalledTimes(2);
  expect(s.onFrame).toHaveBeenCalledTimes(2);
  expect(s.onPaint).toHaveBeenCalledOnce();
  s.lease.close();
  frame();
  await viewing;
  expect(s.drawImage).toHaveBeenCalledTimes(2);
  expect(s.track.detach).toHaveBeenCalledWith(s.video);
  expect(s.clearRect).toHaveBeenCalled();
  expect(s.room.disconnect).toHaveBeenCalled();
});

it('closes an unauthorized room without subscribing to its existing video', async () => {
  const s = setup();
  s.room.name = 'wrong-room';
  await s.run();
  expect(s.pub.setSubscribed).not.toHaveBeenCalled();
  expect(s.lease.signal.aborted).toBe(true);
  expect(s.room.disconnect).toHaveBeenCalled();
});

it('ends a late connection on lease expiry without subscribing, and reconnects only under a new lease', async () => {
  const s = setup();
  let joined!: () => void;
  s.room.connect.mockImplementationOnce(() => new Promise<void>(resolve => { joined = resolve; }));
  const viewing = s.run();
  await vi.waitFor(() => expect(s.room.connect).toHaveBeenCalled());
  s.lease.close();
  await viewing;
  joined();
  await Promise.resolve();
  expect(s.pub.setSubscribed).not.toHaveBeenCalled();
  expect(s.room.disconnect).toHaveBeenCalled();
  const next = setup(), repeat = next.run();
  await vi.waitFor(() => expect(next.pub.setSubscribed).toHaveBeenCalledWith(true));
  next.room.emit('reconnecting');
  await repeat;
  expect(next.lease.signal.aborted).toBe(true);
  expect(next.room.disconnect).toHaveBeenCalled();
});
