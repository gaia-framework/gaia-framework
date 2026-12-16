import { type Ref, useEffect, useRef, useState } from 'react';
import type { MediaDto } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';

interface SavedAudioProps {
  item: MediaDto;
  label: string;
  playerRef?: Ref<HTMLAudioElement>;
}

/** Refresh expired delivery links once, without restarting a healthy player on every library refresh. */
export default function SavedAudio({ item, label, playerRef }: Readonly<SavedAudioProps>) {
  const { mediaService } = useServices();
  const [url, setUrl] = useState(item.signedUrl);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const recovery = useRef<AbortController | null>(null);
  useEffect(() => () => recovery.current?.abort(), []);

  function retry() {
    recovery.current?.abort();
    recovery.current = null;
    setFailed(false);
    setAttempt(current => current + 1);
  }

  async function recover() {
    if (recovery.current) {
      setFailed(true);
      return;
    }

    const controller = new AbortController();
    recovery.current = controller;
    try {
      const media = await mediaService.getMedia(item.id, controller.signal);
      if (controller.signal.aborted) return;
      if (media.signedUrl === url) setFailed(true);
      else setUrl(media.signedUrl);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    }
  }

  return <>
    <audio key={attempt} ref={playerRef} className="w-100" aria-label={label} controls preload="metadata" src={url}
      onError={() => void recover()} />
    {failed && <p className="mb-0" role="alert">
      Audio playback is unavailable.{' '}
      <button type="button" className="btn btn-sm btn-outline-secondary" onClick={retry}>Retry playback</button>
    </p>}
  </>;
}
