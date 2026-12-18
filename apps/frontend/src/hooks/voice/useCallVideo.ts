import { useCallback, useEffect, useRef, useState } from 'react';
import { streamCallVideo, type CameraStreamOptions } from './streamCallVideo';

type Source = 'camera' | 'screen';
type Capture = {
  source: Source;
  sharing: boolean;
  deviceId?: string;
  label?: string;
};

const INTERVAL_MS = 1050;

function frame(video: HTMLVideoElement, canvas: HTMLCanvasElement, maxSide: number): string | undefined {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

  const context = canvas.getContext('2d');
  if (!context) return;

  // Keep small text readable on screen shares. Step down for busy scenes
  // so even high-resolution webcams stay within the 128 KiB JPEG limit.
  for (const [side, quality] of [[maxSide, 0.8], [768, 0.65], [480, 0.5]]) {
    const scale = Math.min(1, side / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    const url = canvas.toDataURL('image/jpeg', quality);
    if (url.startsWith('data:image/jpeg;base64,') && url.length < 174_784) return url.split(',')[1];
  }
}

function stopTracks(stream?: MediaStream) {
  stream?.getTracks().forEach(track => track.stop());
}

function captureError(kind: Source, error: unknown): string {
  if (kind === 'screen') return 'Screen sharing didn’t start. Choose a window or screen to share.';

  switch ((error as Error | undefined)?.name) {
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera found. Connect a webcam or choose another camera.';
    case 'NotReadableError':
      return 'Camera unavailable. Close other apps using it and try again.';
    default:
      return 'Camera unavailable. Check your browser and device permissions.';
  }
}

export function useCallVideo(send: (jpeg: string) => boolean, streamOptions?: CameraStreamOptions) {
  const [capture, setCapture] = useState<Capture>();
  const [pending, setPending] = useState<Source>();
  const [error, setError] = useState<string>();
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const preview = useRef<HTMLVideoElement>(null);
  const request = useRef(0);
  const media = useRef<MediaStream | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  const stopEncoder = useRef<(() => void) | undefined>(undefined);

  const release = useCallback(() => {
    request.current++;
    stopEncoder.current?.();
    stopEncoder.current = undefined;
    window.clearInterval(timer.current);
    stopTracks(media.current);
    media.current = undefined;
    if (preview.current) preview.current.srcObject = null;
  }, []);

  const stop = useCallback((notice?: string) => {
    release();
    setCapture(undefined);
    setPending(undefined);
    setError(notice);
  }, [release]);

  useEffect(() => {
    const hide = () => {
      if (document.hidden) stop();
    };
    const leave = () => stop();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', leave);

    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', leave);
      release();
    };
  }, [release, stop]);

  // Camera labels and stable device IDs may only be available after permission.
  // Hot-plugging a webcam updates the list without activating it.
  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (capture?.source !== 'camera' || !devices?.enumerateDevices) return;

    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const list = await devices.enumerateDevices();
        if (current === revision) {
          setCameras(list.filter(device => device.kind === 'videoinput' && device.deviceId));
        }
      } catch {
        if (current === revision) setCameras([]);
      }
    };

    void refresh();
    devices.addEventListener?.('devicechange', refresh);

    return () => {
      revision++;
      devices.removeEventListener?.('devicechange', refresh);
    };
  }, [capture?.source, capture?.deviceId]);

  async function start(source: Source, deviceId?: string) {
    // Changing the camera always stops transmission before requesting another
    // device. Never silently fall back to a different lens on unplug.
    stop();
    const generation = request.current;
    setPending(source);
    setCameras([]);

    try {
      const stream = source === 'screen'
        ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
        : await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            frameRate: { ideal: Math.max(30, streamOptions?.fps ?? 0) },
            ...(deviceId && { deviceId: { exact: deviceId } }),
          },
          audio: false,
        });

      const video = preview.current;
      if (request.current !== generation || !video || document.hidden) return stopTracks(stream);

      media.current = stream;
      const track = stream.getVideoTracks()[0];
      track.addEventListener('ended', () => {
        if (request.current !== generation) return;
        stop(source === 'camera' ? 'Camera disconnected. Your audio call is still active.' : 'Screen sharing ended.');
      }, { once: true });
      video.srcObject = stream;
      await video.play();
      if (request.current !== generation) return;
      if (track.readyState === 'ended') return stop('Video ended. Your audio call is still active.');

      setCapture({ source, deviceId: track.getSettings?.().deviceId ?? deviceId, label: track.label, sharing: source === 'screen' });
      setPending(undefined);
    } catch (reason) {
      if (request.current === generation) stop(captureError(source, reason));
    }
  }

  useEffect(() => {
    if (!capture?.sharing) return;

    const generation = request.current;
    if (streamOptions) {
      if (!preview.current) return;

      const close = streamCallVideo(preview.current, streamOptions, capture.source === 'screen',
        () => stop('This browser couldn’t stream H.264 video. Try a different browser or device. Audio is still connected.'),
        () => stop('Video couldn’t be sent. Your audio call is still active. Try sharing again.'));
      stopEncoder.current = close;
      return close;
    }

    const canvas = document.createElement('canvas');
    let missed = 0;
    const transmit = () => {
      if (request.current !== generation || document.hidden || !preview.current) return;

      try {
        const jpeg = frame(preview.current, canvas, capture.source === 'screen' ? 1280 : 768);
        if (jpeg && send(jpeg)) {
          missed = 0;
        } else if (++missed >= 5) {
          stop('Video couldn’t be sent. Your audio call is still active. Try sharing again.');
        }
      } catch {
        stop('Video sharing stopped. You can continue the audio call.');
      }
    };

    timer.current = window.setInterval(transmit, INTERVAL_MS);
    transmit();

    return () => window.clearInterval(timer.current);
  }, [capture, send, stop, streamOptions]);

  function shareCamera() {
    setCapture(current => current?.source === 'camera' ? { ...current, sharing: true } : current);
  }

  return { preview, capture, cameras, pending, error, start, stop, shareCamera };
}
