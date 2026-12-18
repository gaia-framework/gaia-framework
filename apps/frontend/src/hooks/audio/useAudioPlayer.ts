import { useEffect, useRef, useCallback } from 'react';
import { WebAudioPlayer } from '../../lib/audio/WebAudioPlayer';
import { resampleBuffer } from '../../utils/audioUtils';

interface UseAudioPlayerParams {
  onPlayError?: (error: Error) => void;
}

export function useAudioPlayer({ onPlayError }: UseAudioPlayerParams) {
  const playerRef = useRef<WebAudioPlayer | null>(null);
  const schedulingChainRef = useRef(Promise.resolve(true));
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
      if (!player || playbackGeneration !== playbackGenerationRef.current) return false;

      const binaryString = atob(base64Audio);
      const len = binaryString.length;
      if (!len || len % 2) throw new Error('Invalid PCM16 audio frame');
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      const pcm16 = new Int16Array(bytes.buffer);
      const float32 = player.convertPCM16ToFloat32(pcm16);
      const inputSampleRate = 24000;
      const outputSampleRate = player.audioContext.sampleRate;
      const resampledFloat32 = await resampleBuffer(float32, inputSampleRate, outputSampleRate);
      if (playbackGeneration !== playbackGenerationRef.current) return false;
      player.playResampledBuffer(resampledFloat32);
      return true;
    }).catch((error) => {
      if (playbackGeneration === playbackGenerationRef.current) onPlayError?.(error as Error);
      return false;
    });

    schedulingChainRef.current = scheduledPlayback;
    return scheduledPlayback;
  }, [onPlayError]);

  const clearPlayer = useCallback(() => {
    playbackGenerationRef.current += 1;
    schedulingChainRef.current = Promise.resolve(true);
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
