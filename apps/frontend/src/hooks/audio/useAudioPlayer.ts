import { useEffect, useRef, useCallback } from 'react';
import { WebAudioPlayer } from '../../lib/audio/WebAudioPlayer';
import { resampleBuffer } from '../../utils/audioUtils';

interface UseAudioPlayerParams {
  onPlayError?: (error: Error) => void;
}

export function useAudioPlayer({ onPlayError }: UseAudioPlayerParams) {
  const playerRef = useRef<WebAudioPlayer | null>(null);
  const schedulingChainRef = useRef<Promise<void>>(Promise.resolve());
  const playbackGenerationRef = useRef(0);

  useEffect(() => {
    playerRef.current = new WebAudioPlayer();
    return () => {
      playbackGenerationRef.current += 1;
      playerRef.current?.clear();
    };
  }, []);

  const playAudioFromBase64 = useCallback((base64Audio: string) => {
    const playbackGeneration = playbackGenerationRef.current;
    const scheduledPlayback = schedulingChainRef.current.then(async () => {
      const player = playerRef.current;
      if (!player) return;

      const binaryString = atob(base64Audio);
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      const pcm16 = new Int16Array(bytes.buffer);
      const float32 = player.convertPCM16ToFloat32(pcm16);
      const inputSampleRate = 24000;
      const outputSampleRate = player.audioContext.sampleRate;
      const resampledFloat32 = await resampleBuffer(float32, inputSampleRate, outputSampleRate);
      if (playbackGeneration !== playbackGenerationRef.current) {
        return;
      }

      try {
        player.playResampledBuffer(resampledFloat32);
      } catch (error) {
        onPlayError?.(error as Error);
      }
    }).catch((error) => {
      onPlayError?.(error as Error);
    });

    schedulingChainRef.current = scheduledPlayback.catch(() => undefined);
    return scheduledPlayback;
  }, [onPlayError]);

  const clearPlayer = useCallback(() => {
    playbackGenerationRef.current += 1;
    playerRef.current?.clear();
  }, []);

  const waitForPlaybackCompletion = useCallback(async () => {
    const generation = playbackGenerationRef.current;
    await schedulingChainRef.current;
    if (!playerRef.current || generation !== playbackGenerationRef.current) return 'interrupted';
    const result = await playerRef.current.waitForPlaybackCompletion();
    return generation === playbackGenerationRef.current ? result : 'interrupted';
  }, []);

  return {
    playAudioFromBase64,
    clearPlayer,
    getAudioContext: () => playerRef.current?.audioContext,
    waitForPlaybackCompletion,
  };
}
