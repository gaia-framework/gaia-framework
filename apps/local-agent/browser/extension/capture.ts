// An offscreen document consumes only the explicitly selected tab video.
// Neither microphone audio nor tab audio is requested or retained.
const streams = new Map<string, { video: HTMLVideoElement; stream: MediaStream }>();

function release(id: string) {
  const active = streams.get(id);
  if (!active) return;
  const { video, stream } = active;
  streams.delete(id);
  for (const track of stream.getTracks()) track.stop();
  video.srcObject = null;
}

async function start({ streamId, id }: { streamId: string; id: string }) {
  release(id);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId },
    } as MediaTrackConstraints,
  });
  const video = document.createElement('video');
  video.muted = true;
  streams.set(id, { video, stream });
  const [track] = stream.getVideoTracks();
  track.addEventListener('ended', () => {
    if (streams.get(id)?.stream === stream) {
      release(id);
      void chrome.runtime.sendMessage({ ended: id });
    }
  });
  video.srcObject = stream;
  await video.play();
  return { ready: true };
}

function frame({ id, width, height }: { id: string; width: number; height: number }) {
  const active = streams.get(id);
  if (!active) throw new Error('Capture closed');
  const { video, stream } = active;
  const [track] = stream.getVideoTracks();
  if (track.readyState !== 'live' || track.muted || video.readyState < 2) throw new Error('No live frame');
  const scale = Math.min(1, 1664 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Capture unavailable');
  // Chrome fits the source viewport into a fixed video frame. Preserve the
  // CSS-pixel coordinate system, including after the user resizes a window.
  const ratio = Math.min(video.videoWidth / width, video.videoHeight / height);
  const sourceWidth = width * ratio;
  const sourceHeight = height * ratio;
  ctx.drawImage(
    video,
    (video.videoWidth - sourceWidth) / 2,
    (video.videoHeight - sourceHeight) / 2,
    sourceWidth,
    sourceHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  for (const quality of [0.7, 0.49, 0.29]) {
    const jpeg = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    if (jpeg && jpeg.length < 430000) return { jpeg };
  }
  throw new Error('Frame too large');
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || msg.to !== 'capture') return;
  if (msg.streamId) {
    start(msg)
      .then(reply)
      .catch(() => {
        release(msg.id);
        reply({ failed: true });
      });
    return true;
  }
  try {
    reply(frame(msg));
  } catch {
    reply({ failed: true });
  }
});
window.addEventListener('pagehide', () => {
  for (const id of streams.keys()) release(id);
});
