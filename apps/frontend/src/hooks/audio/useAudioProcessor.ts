import { useRef, useCallback, useEffect } from 'react';
import { floatTo16BitPCM, resampleBuffer } from '../../utils/audioUtils';
import { voiceTiming } from '../../utils/voice/voiceTiming';

const BATCH_DURATION_SEC = 0.1;
const TARGET_SAMPLE_RATE = 24000;
// 200 ms of 24 kHz PCM16. Leave room below the transport's 500 ms hard limit.
const CAPTURE_HIGH_WATER_BYTES = TARGET_SAMPLE_RATE * 2 * 0.2;

function takeAudioBatch(chunks: Float32Array[], samples: number): Float32Array {
  const batch = new Float32Array(samples);
  let offset = 0;

  while (offset < samples) {
    const chunk = chunks[0];
    const length = Math.min(chunk.length, samples - offset);
    batch.set(chunk.subarray(0, length), offset);
    offset += length;

    if (length === chunk.length)
      chunks.shift();
    else
      chunks[0] = chunk.subarray(length);
  }

  return batch;
}

interface UseAudioProcessorParams {
  onProcessedChunk: (pcm16Array: Uint8Array) => void;
  getInputSampleRate: () => number | undefined;
  getBufferedAmount?: () => number;
  onError?: (error: Error) => void;
  batchDurationSec?: number;
}

export function useAudioProcessor({
  onProcessedChunk, getInputSampleRate, getBufferedAmount, onError, batchDurationSec = BATCH_DURATION_SEC
}: UseAudioProcessorParams) {
  const pendingChunksRef = useRef<Float32Array[]>([]);
  const pendingSamplesRef = useRef(0);
  const processingRef = useRef<Promise<void>>(Promise.resolve());
  const generationRef = useRef(0);
  const queuedSamplesRef = useRef(0);

  const reset = useCallback(() => {
    generationRef.current++;
    pendingChunksRef.current = [];
    pendingSamplesRef.current = 0;
    queuedSamplesRef.current = 0;
    processingRef.current = Promise.resolve();
  }, []);
  useEffect(() => reset, [reset]);

  const processBatchedAudio = useCallback((combined: Float32Array, inputSampleRate: number) => {
    const generation = generationRef.current;
    queuedSamplesRef.current += combined.length;
    const queuedAt = performance.now();

    if (queuedSamplesRef.current > inputSampleRate * 2) {
      voiceTiming('capture.overload', {
        inputSampleRate, queuedSamples: queuedSamplesRef.current,
        queuedMs: queuedSamplesRef.current / inputSampleRate * 1000,
        pendingSamples: pendingSamplesRef.current,
      });
      reset();
      onError?.(new Error('Audio processing could not keep up with microphone capture.'));

      return;
    }

    const task = processingRef.current.then(async () => {
      if (generation !== generationRef.current)
        return;

      // Worklet callbacks can arrive in one burst after a busy render. Yield to
      // socket I/O before converting more audio. Never resend or reorder frames.
      if (getBufferedAmount && getBufferedAmount() > CAPTURE_HIGH_WATER_BYTES) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (generation !== generationRef.current) return;
      }

      const startedAt = performance.now();

      const resampledFloat32 = await resampleBuffer(combined, inputSampleRate, TARGET_SAMPLE_RATE);

      if (generation === generationRef.current) {
        voiceTiming('capture.converted', {
          inputSampleRate, inputSamples: combined.length, outputSamples: resampledFloat32.length,
          queueWaitMs: startedAt - queuedAt, conversionMs: performance.now() - startedAt,
          queuedMs: queuedSamplesRef.current / inputSampleRate * 1000,
        }, 1000);
        queuedSamplesRef.current -= combined.length;
        onProcessedChunk(floatTo16BitPCM(resampledFloat32));
      }
    });
    // A rejected conversion must not poison subsequent capture or leak a rejection.
    processingRef.current = task.catch(() => {
      if (generation !== generationRef.current)
        return;

      voiceTiming('capture.conversion_failed', {
        inputSampleRate, queuedSamples: queuedSamplesRef.current,
        elapsedMs: performance.now() - queuedAt,
      });
      reset();
      onError?.(new Error('Microphone audio processing failed.'));
    });
  }, [onProcessedChunk, getBufferedAmount, reset, onError]);

  const maybeProcessBatch = useCallback(() => {
    const inputSampleRate = getInputSampleRate();

    if (!inputSampleRate || !Number.isFinite(inputSampleRate) || !Number.isFinite(batchDurationSec))
      return;

    const neededSamples = Math.floor(inputSampleRate * batchDurationSec);

    if (neededSamples < 1)
      return;

    // Retain quantum overshoot for the next frame. Resampling a fresh rounded-up
    // batch each time makes 44.1 kHz capture drift ahead of the 24 kHz clock.
    while (pendingSamplesRef.current >= neededSamples) {
      const batch = takeAudioBatch(pendingChunksRef.current, neededSamples);
      pendingSamplesRef.current -= neededSamples;
      processBatchedAudio(batch, inputSampleRate);
    }
  }, [processBatchedAudio, getInputSampleRate, batchDurationSec]);

  const addChunk = useCallback((float32Array: Float32Array) => {
    pendingChunksRef.current.push(float32Array);
    pendingSamplesRef.current += float32Array.length;
    maybeProcessBatch();
  }, [maybeProcessBatch]);

  return {
    addChunk,
    reset
  };
}
