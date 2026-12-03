import type { RemoteParticipant, RemoteTrackPublication, RemoteVideoTrack } from 'livekit-client';
import type { WorkspaceDesktopLiveKitLease } from '@gaia-framework/browser-sdk';

/** A receive-only room held open by GAIA's authenticated HTTP lease. Input stays on the workspace channel. */
export async function playLiveKitDesktop(lease: WorkspaceDesktopLiveKitLease, canvas: HTMLCanvasElement,
  onPaint: () => void, onFrame: () => void, viewClosed?: AbortSignal): Promise<void> {
  const { grant, signal } = lease;
  const { Room, RoomEvent, Track } = await import('livekit-client');
  signal.throwIfAborted();
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Desktop canvas unavailable');
  const room = new Room({ adaptiveStream: false, dynacast: false, reconnectPolicy: { nextRetryDelayInMs: () => null } });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  let attached: RemoteVideoTrack | undefined;
  let callback: number | undefined;
  let joined = false, painted = false, finished = false;
  let stop!: () => void;
  const done = new Promise<void>(resolve => {
    stop = () => {
      finished = true;
      resolve();
    };
  });
  const matches = (publication: RemoteTrackPublication, participant: RemoteParticipant) =>
    joined && !finished && !signal.aborted && participant.identity === grant.publisherIdentity
    && publication.trackName === grant.trackName && publication.kind === Track.Kind.Video
    && publication.source === Track.Source.ScreenShare;
  const subscribe = (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
    publication.setSubscribed(matches(publication, participant));
  };
  const frame = () => {
    if (finished || signal.aborted || !attached) return;
    if (video.videoWidth !== 1280 || video.videoHeight !== 800) {
      stop();
      return;
    }
    try {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      onFrame();
      if (!painted) {
        painted = true;
        onPaint();
      }
      callback = video.requestVideoFrameCallback(frame);
    } catch { stop(); }
  };
  room.on(RoomEvent.TrackPublished, subscribe);
  room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
    if (!matches(publication, participant) || track.kind !== Track.Kind.Video) {
      publication.setSubscribed(false);
      return;
    }
    if (attached) {
      stop();
      return;
    }
    attached = track as RemoteVideoTrack;
    attached.attach(video);
    callback = video.requestVideoFrameCallback(frame);
    void video.play().catch(stop);
  });
  room.on(RoomEvent.TrackUnsubscribed, track => { if (track === attached) stop(); });
  room.on(RoomEvent.Reconnecting, stop).on(RoomEvent.SignalReconnecting, stop).on(RoomEvent.Disconnected, stop);
  signal.addEventListener('abort', stop, { once: true });
  try {
    // A lease can expire while the SDK is still joining. A late connection never subscribes.
    void room.connect(grant.url, grant.token, { autoSubscribe: false }).then(async () => {
      if (finished || signal.aborted) {
        await room.disconnect();
        return;
      }
      if (room.name !== grant.room || room.localParticipant.identity !== grant.identity) {
        stop();
        return;
      }
      joined = true;
      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.trackPublications.values()) subscribe(publication, participant);
      }
    }).catch(stop);
    await done;
  } finally {
    signal.removeEventListener('abort', stop);
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    attached?.detach(video);
    video.srcObject = null;
    // An intentional pause retains the last picture. A revoked or interrupted lease clears it.
    if (!viewClosed?.aborted) context.clearRect(0, 0, canvas.width, canvas.height);
    lease.close();
    try { await room.disconnect(); } finally { room.removeAllListeners(); }
  }
}
