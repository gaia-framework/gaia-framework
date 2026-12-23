import { toast } from 'react-toastify';
import { useCallback } from 'react';
import { useAudioWorkletRecorder } from './useAudioWorkletRecorder';
import { useAudioProcessor } from './useAudioProcessor';
import { useAudioPlayer } from './useAudioPlayer';
import logger from '../../utils/logger';

interface UseAudioSessionParams {
  onAudioChunk: (pcm16Array: Uint8Array) => void;
  onPlayError?: (error: Error) => void;
  continuousDuplex?: boolean;
  getBufferedAmount?: () => number;
  onCaptureError?: (error: Error) => void;
}

export function useAudioSession({
  onAudioChunk, onPlayError, continuousDuplex = false, onCaptureError, getBufferedAmount
}: UseAudioSessionParams) {
  const { playAudioFromBase64, clearPlayer, getAudioContext, waitForPlaybackCompletion } = useAudioPlayer({ onPlayError });

  const {
    startRecording,
    stopRecording: stopCapture,
    isRecording,
    getSampleRate,
    setMicrophoneMuted,
  } = useAudioWorkletRecorder({
    continuousDuplex,
    onChunk: (float32Array: Float32Array) => {
      addChunk(float32Array);
    },
    onError: (error) => {
      logger.error(error);
      toast.error('Could not access the microphone. Please check your permissions.');
      onCaptureError?.(error);
    }
  });

  const { addChunk, reset } = useAudioProcessor({
    batchDurationSec: continuousDuplex ? 0.04 : 0.1,
    onProcessedChunk: onAudioChunk,
    getInputSampleRate: getSampleRate,
    getBufferedAmount: continuousDuplex ? getBufferedAmount : undefined,
    onError: error => {
      stopCapture();
      toast.error(error.message);
      onCaptureError?.(error);
    },
  });

  const stopRecording = useCallback(() => {
    reset();
    stopCapture();
  }, [reset, stopCapture]);

  return {
    startRecording,
    stopRecording,
    purgeMicrophone: reset,
    setMicrophoneMuted,
    playAudioFromBase64,
    clearPlayer,
    isRecording,
    waitForPlaybackCompletion,
    getPlayerAudioContext: getAudioContext
  };
}
