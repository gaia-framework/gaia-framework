import { useEffect, useRef, useState } from 'react';
import { useAudio } from './useAudio';
import { voiceCallCoordinator } from '../../services/voice/VoiceCallCoordinator';
import { notifyVoicePlaybackBlocked } from '../../utils/voice/voicePlaybackNotice';

interface MessageAudioSource {
  source: string | Blob;
  onReady?: () => void;
  recover?: (failedUrl: string) => Promise<string | null>;
}

interface PlaybackAttempt {
  dispose: () => void;
  audio?: HTMLAudioElement;
}

/** Owns on-demand message playback, including cancellation during URL/TTS loading. */
export function useMessagePlayback(messageId?: string) {
  const audioContext = useAudio();
  const contextRef = useRef(audioContext);
  contextRef.current = audioContext;
  const attemptRef = useRef<PlaybackAttempt | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [error, setError] = useState<string>();

  useEffect(() => {
    setStatus('idle');
    setError(undefined);

    return () => {
      attemptRef.current?.dispose();
      attemptRef.current = null;
    };
  }, [messageId]);

  useEffect(() => {
    if (attemptRef.current?.audio)
      attemptRef.current.audio.volume = audioContext.volume;
  }, [audioContext.volume]);

  const toggle = async (resolveSource: (signal: AbortSignal) => Promise<MessageAudioSource>) => {
    if (attemptRef.current) {
      attemptRef.current.dispose();
      attemptRef.current = null;
      setStatus('idle');

      return;
    }

    const request = new AbortController();
    const attempt: PlaybackAttempt = { dispose: () => { request.abort(); voiceCallCoordinator.stopRecording(attempt); } };
    attemptRef.current = attempt;

    const isCurrent = () => attemptRef.current === attempt;

    const finish = (failed = false) => {
      if (!isCurrent())
        return;

      attempt.dispose();
      attemptRef.current = null;
      setStatus('idle');

      if (failed)
        setError('Audio could not be played. Please try again.');
    };

    setError(undefined);

    if (!voiceCallCoordinator.playRecording(attempt, () => finish())) {
      finish();
      notifyVoicePlaybackBlocked();

      return;
    }

    setStatus('loading');

    try {
      const { source, onReady, recover } = await resolveSource(request.signal);

      if (!isCurrent())
        return;

      const objectUrl = source instanceof Blob ? URL.createObjectURL(source) : undefined;
      // Preserve the delivery URL spelling; audio.src resolves relative paths.
      let assignedUrl = objectUrl ?? (source as string);
      const audio = new Audio(assignedUrl);
      attempt.audio = audio;
      audio.volume = contextRef.current.volume;
      let notifiedPlaying = false;
      attempt.dispose = () => {
        request.abort();
        voiceCallCoordinator.stopRecording(attempt);
        audio.onended = null;
        audio.onerror = null;
        audio.onloadedmetadata = null;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();

        if (objectUrl)
          URL.revokeObjectURL(objectUrl);
        if (notifiedPlaying)
          contextRef.current.handleAudioEnd();
      };

      const play = async () => {
        await audio.play();

        if (!isCurrent())
          return;

        setStatus('playing');

        if (!notifiedPlaying) {
          notifiedPlaying = true;
          contextRef.current.handleAudioPlay();
        }
      };

      let recovering = false;
      let recoveryUsed = false;

      const recoverOrFinish = async () => {
        if (!isCurrent() || recovering)
          return;

        if (!recover || recoveryUsed) {
          finish(true);

          return;
        }

        recoveryUsed = true;
        recovering = true;

        try {
          const url = await recover(assignedUrl);

          if (!isCurrent())
            return;

          if (!url || url === assignedUrl) {
            finish(true);

            return;
          }

          assignedUrl = url;
          audio.src = url;

          await play();
        } catch {
          finish(true);
        }
        finally {
          recovering = false;
        }
      };

      audio.onended = () => finish();
      audio.onloadedmetadata = () => {
        if (isCurrent())
          onReady?.();
      };
      audio.onerror = () => {
        void recoverOrFinish();
      };

      await play().catch(recoverOrFinish);
    } catch {
      finish(true);
    }
  };

  return { status, error, toggle };
}
