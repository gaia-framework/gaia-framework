import { useRef, useCallback, useEffect } from 'react';
import logger from '../../utils/logger';
import { voiceTiming } from '../../utils/voice/voiceTiming';

interface UseAudioWorkletRecorderParams {
  onChunk: (chunk: Float32Array) => void;
  onError?: (error: Error) => void;
  continuousDuplex?: boolean;
}

function createCaptureContext(sampleRate?: number): AudioContext {
  const Context = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!Context)
    throw new Error('AudioContext not supported in this browser.');

  return sampleRate === undefined ? new Context() : new Context({ sampleRate });
}

function isUnsupportedRate(error: unknown): error is DOMException {
  return error instanceof DOMException && error.name === 'NotSupportedError';
}

function createPreferredCaptureContext(preferredRate: boolean) {
  try {
    return { context: createCaptureContext(preferredRate ? 24_000 : undefined), preferredRate };
  } catch (error) {
    if (!preferredRate || !isUnsupportedRate(error))
      throw error;

    return { context: createCaptureContext(), preferredRate: false };
  }
}

export function useAudioWorkletRecorder({ onChunk, onError, continuousDuplex = false }: UseAudioWorkletRecorderParams) {
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioWorkletNodeRef = useRef<AudioWorkletNode | null>(null);
  const captureSinkRef = useRef<GainNode | null>(null);
  const mediaStreamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const isRecordingRef = useRef(false);
  const startingRef = useRef(false);
  const generationRef = useRef(0);
  const captureGeneration = useRef(0);
  const captureMuted = useRef(false);

  const setMicrophoneMuted = useCallback((muted: boolean) => {
    captureMuted.current = muted;
    captureGeneration.current++;
    mediaStreamRef.current?.getAudioTracks().forEach(track => {
      track.enabled = !muted;
    });
    audioWorkletNodeRef.current?.port.postMessage({ type: 'voice.capture.state', generation: captureGeneration.current, muted });
  }, []);

  const releaseAudioGraph = useCallback(async () => {
    if (mediaStreamSourceRef.current) {
      mediaStreamSourceRef.current.disconnect();
      mediaStreamSourceRef.current = null;
    }

    if (audioWorkletNodeRef.current) {
      audioWorkletNodeRef.current.port.onmessage = null;
      audioWorkletNodeRef.current.disconnect();
      audioWorkletNodeRef.current = null;
    }

    if (captureSinkRef.current) {
      captureSinkRef.current.disconnect();
      captureSinkRef.current = null;
    }
    const context = audioContextRef.current;
    audioContextRef.current = null;

    await context?.close().catch(() => {});
  }, []);

  const stopRecording = useCallback(() => {
    generationRef.current++;
    startingRef.current = false;
    void releaseAudioGraph();

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop());
      mediaStreamRef.current = null;
    }

    isRecordingRef.current = false;
  }, [releaseAudioGraph]);

  useEffect(() => stopRecording, [stopRecording]);

  const initializeAudioWorklet = useCallback(async (generation: number) => {
    if (!audioContextRef.current)
      return;

    const audioContext = audioContextRef.current;

    if (audioContext.audioWorklet && audioContext.audioWorklet.addModule) {
      await audioContext.audioWorklet.addModule('/processor.js');

      if (generation !== generationRef.current)
        return;

      const node = new AudioWorkletNode(audioContext, 'record-processor');
      audioWorkletNodeRef.current = node;

      let lastChunkAt = 0;
      node.port.onmessage = (event) => {
        const now = performance.now();

        if (lastChunkAt && now - lastChunkAt > 250)
          voiceTiming('capture.delivery_gap', {
            gapMs: now - lastChunkAt, inputSampleRate: audioContext.sampleRate,
            contextRunning: audioContext.state === 'running',
          });

        lastChunkAt = now;

        if (continuousDuplex) {
          if (event.data?.generation !== captureGeneration.current || !(event.data.pcm instanceof Float32Array))
            return;

          onChunk(captureMuted.current ? new Float32Array(event.data.pcm.length) : event.data.pcm);
        } else
          onChunk(event.data as Float32Array);
      };

      if (continuousDuplex)
        node.port.postMessage({ type: 'voice.capture.state', generation: captureGeneration.current, muted: captureMuted.current });

      // Keep the capture graph in the renderer without microphone loopback.
      const sink = audioContext.createGain();
      captureSinkRef.current = sink;
      sink.gain.value = 0;
      node.connect(sink);
      sink.connect(audioContext.destination);
    } else {
      throw new Error('AudioWorklet not supported in this browser.');
    }
  }, [onChunk, continuousDuplex]);

  const prepareAudioGraph = useCallback(async (stream: MediaStream, generation: number) => {
    const prepared = createPreferredCaptureContext(continuousDuplex);
    const preferredRate = prepared.preferredRate;
    audioContextRef.current = prepared.context;

    await initializeAudioWorklet(generation);

    if (generation !== generationRef.current || !audioWorkletNodeRef.current)
      return false;

    try {
      mediaStreamSourceRef.current = audioContextRef.current!.createMediaStreamSource(stream);
    } catch (error) {
      // Older browsers may reject connecting a device-rate stream to a 24 kHz context.
      if (!preferredRate || !isUnsupportedRate(error) || !/sample[ -]?rate/i.test(error.message))
        throw error;

      await releaseAudioGraph();

      if (generation !== generationRef.current)
        return false;

      audioContextRef.current = createCaptureContext();

      await initializeAudioWorklet(generation);

      if (generation !== generationRef.current || !audioWorkletNodeRef.current)
        return false;

      mediaStreamSourceRef.current = audioContextRef.current!.createMediaStreamSource(stream);
    }

    mediaStreamSourceRef.current.connect(audioWorkletNodeRef.current);
    const context = audioContextRef.current!;
    context.onstatechange = () => voiceTiming('capture.context_state', {
      inputSampleRate: context.sampleRate,
      contextRunning: context.state === 'running', contextSuspended: context.state === 'suspended',
      contextClosed: context.state === 'closed',
    });

    if (context.state !== 'running')
      await context.resume();

    voiceTiming('capture.context_ready', {
      inputSampleRate: context.sampleRate, requested24k: continuousDuplex, native24k: context.sampleRate === 24_000,
    });

    return generation === generationRef.current;
  }, [continuousDuplex, initializeAudioWorklet, releaseAudioGraph]);

  const startRecording = useCallback(async () => {
    if (isRecordingRef.current || startingRef.current) {
      return isRecordingRef.current;
    }

    const generation = ++generationRef.current;
    startingRef.current = true;

    try {
      voiceTiming('capture.start_requested', { continuousDuplex, muted: captureMuted.current }, 1000);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: continuousDuplex
          ? {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1
          } : true
      });

      if (generation !== generationRef.current) {
        stream.getTracks().forEach(track => track.stop());

        return false;
      }

      const audioTracks = stream.getAudioTracks();
      voiceTiming('capture.permission_received', {
        tracks: audioTracks.length,
        sampleRate: audioTracks[0]?.getSettings?.().sampleRate,
      }, 1000);

      mediaStreamRef.current = stream;

      if (continuousDuplex)
        stream.getAudioTracks().forEach(track => {
          track.enabled = !captureMuted.current;
        });

      if (!await prepareAudioGraph(stream, generation))
        return false;

      isRecordingRef.current = true;
      return true;
    } catch (err) {
      if (generation !== generationRef.current)
        return false;

      stopRecording();
      logger.error('Error accessing microphone:', err);
      onError?.(err instanceof Error || err instanceof DOMException ? err : new Error('Microphone capture could not start.'));
      return false;
    } finally {
      if (generation === generationRef.current)
        startingRef.current = false;
    }
  }, [prepareAudioGraph, onError, stopRecording, continuousDuplex]);

  const getSampleRate = useCallback(() => {
    return audioContextRef.current?.sampleRate;
  }, []);

  return {
    startRecording,
    stopRecording,
    isRecording: isRecordingRef.current,
    getSampleRate,
    setMicrophoneMuted
  };
}
