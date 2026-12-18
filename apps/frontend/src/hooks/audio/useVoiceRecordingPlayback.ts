import { voiceTiming } from '../../utils/voice/voiceTiming';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceRecordingSegment } from '@gaia-framework/browser-sdk';
import { useServices } from '../useServices';
import { voiceCallCoordinator } from '../../services/voice/VoiceCallCoordinator';
import { notifyVoicePlaybackBlocked } from '../../utils/voice/voicePlaybackNotice';

/** Bounded streaming playback shared by call collections and caption actions. */
export function useVoiceRecordingPlayback(sessionId?: string, entryId?: string, active = false) {
  const { realtimeService } = useServices();
  const audio = useRef<HTMLAudioElement>(null);
  const generation = useRef(0);
  const owner = useRef({});
  const remaining = useRef<string[]>([]);
  const request = useRef<AbortController | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const stop = useCallback(() => {
    generation.current++;
    request.current?.abort();
    remaining.current = [];
    voiceCallCoordinator.stopRecording(owner.current);
    setPlaying(false);
    setLoading(false);
    setNotice(undefined);

    if (audio.current) {
      audio.current.pause();
      audio.current.removeAttribute('src');
      audio.current.load();
    }
  }, []);
  useEffect(() => {
    stop();
    setError(undefined);

    return stop;
  }, [sessionId, entryId, active, stop]);

  const next = async (expected = generation.current) => {
    const id = remaining.current.shift();

    if (!id) {
      stop();

      return;
    }
    try {
      request.current?.abort();
      request.current = new AbortController();
      const items = (await realtimeService.getRecordings(sessionId!, request.current.signal)).recordings;

      if (generation.current !== expected || !audio.current)
        return;

      const url = items.find(segment => segment.id === id)?.media?.url;

      if (!url)
        throw new Error('Recording unavailable');

      audio.current.src = url;

      await audio.current.play();

      if (generation.current === expected) {
        setLoading(false);
        setPlaying(true);
      }
    } catch {
      if (generation.current === expected) {
        stop();
        setError('Replay stopped. Refresh recordings and try again.');
      }
    }
  };

  const play = async (segments?: VoiceRecordingSegment[]) => {
    stop();
    setError(undefined);

    if (!sessionId)
      return;

    if (active || !voiceCallCoordinator.playRecording(owner.current, stop)) {
      notifyVoicePlaybackBlocked();

      return;
    }

    const expected = generation.current;
    voiceTiming('replay.requested', { sessionId, entryId });
    setLoading(true);
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      const controller = new AbortController();
      request.current = controller;
      const signal = controller.signal;

      if (entryId)
        timeout = setTimeout(() => controller.abort(), 30000);

      let replay = entryId ? await realtimeService.getEntryReplay(sessionId, entryId, signal) : undefined;

      while (replay?.scope === 'message' && replay.status === 'preparing') {
        if (generation.current !== expected)
          return;
        if (replay.sessionId !== sessionId || replay.entryId !== entryId)
          throw new Error('Recording ownership mismatch');

        setNotice('Preparing message audio…');

        await waitForClipUpdate(sessionId, entryId!, signal);

        replay = await realtimeService.getEntryReplay(sessionId, entryId!, signal);
      }

      signal.throwIfAborted();

      if (generation.current !== expected)
        return;

      clearTimeout(timeout);
      setNotice(undefined);

      if (replay && (replay.sessionId !== sessionId || replay.entryId !== entryId))
        throw new Error('Recording ownership mismatch');

      if (replay?.scope === 'session') {
        stop();
        setNotice('No separate recording is available for this message. Open Call recordings & export in the message menu and choose GAIA audio.');

        return;
      }
      if (replay?.scope === 'message') {
        if (!replay.media?.url || !['available', 'partial'].includes(replay.status)) {
          stop();
          setNotice(replay.status === 'disabled'
            ? 'Message recording is disabled.' : 'This message recording is unavailable.');

          return;
        }

        // Coverage includes padding around the provider's caption timestamps.
        // A partial range does not establish missing spoken words. Preserve coverage
        // in recording details; play the original clip without making that claim.
        if (!audio.current)
          throw new Error('Message audio player is unavailable');

        audio.current.src = replay.media.url;

        await audio.current.play();

        voiceTiming('replay.started', { sessionId, entryId });

        if (generation.current === expected) {
          setLoading(false);
          setPlaying(true);
        }

        return;
      }

      const items = segments ?? [];
      remaining.current = items.filter(item => item.mediaId
        && (item.status === 'available' || item.status === 'partial'))
        .sort((a, b) => a.epoch - b.epoch || a.index - b.index).map(item => item.id);

      if (!remaining.current.length) {
        stop();
        setError('No saved voice audio is available for this call yet.');

        return;
      }

      await next(expected);
    } catch {
      if (generation.current === expected) {
        stop();
        setError('The original recording is unavailable. Open call recordings to refresh or export saved audio.');
      }
    } finally {
      clearTimeout(timeout);
    }
  };

  const failed = () => {
    if (playing) {
      stop();
      setError('Replay stopped. Try again to refresh media access.');
    }
  };

  return {
    audio,
    playing,
    loading,
    error,
    notice,
    stop,
    play,
    next: () => void next(),
    failed
  };
}

/** A pending click owns playback until it starts, is cancelled, or its bounded deadline expires. */
function waitForClipUpdate(sessionId: string, entryId: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      cleanup();
      resolve();
    };

    const abort = () => {
      cleanup();
      reject(signal.reason);
    };

    const updated = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; entryId: string }>).detail;

      if (detail?.sessionId === sessionId && detail.entryId === entryId)
        finish();
    };

    const timer = setTimeout(finish, 1000);

    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      window.removeEventListener('gaia:voice-clip-updated', updated);
    };

    signal.addEventListener('abort', abort, { once: true });
    window.addEventListener('gaia:voice-clip-updated', updated);

    if (signal.aborted)
      abort();
  });
}
