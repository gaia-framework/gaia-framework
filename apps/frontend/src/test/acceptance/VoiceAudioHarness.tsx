import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserVoiceAudioPlayer } from '@gaia-framework/browser-sdk';
import { useAudioProcessor } from '../../hooks/audio/useAudioProcessor';
import { useAudioWorkletRecorder } from '../../hooks/audio/useAudioWorkletRecorder';

interface Metrics {
  status: string;
  inputRate: number;
  sourceRate: number;
  inputSeconds: number;
  outputSeconds: number;
  convertedInputSeconds: number;
  conversions: number;
  maximumConversionMs: number;
  totalConversionMs: number;
  maximumDeliveryGapMs: number;
  playbackQueuedSamples: number;
  maximumPlaybackQueuedSamples: number;
  playbackDiscardedSamples: number;
  elapsedMs: number;
  errors: string[];
}

const initialMetrics = (): Metrics => ({
  status: 'Idle',
  inputRate: 0,
  sourceRate: 0,
  inputSeconds: 0,
  outputSeconds: 0,
  convertedInputSeconds: 0,
  conversions: 0,
  maximumConversionMs: 0,
  totalConversionMs: 0,
  maximumDeliveryGapMs: 0,
  playbackQueuedSamples: 0,
  maximumPlaybackQueuedSamples: 0,
  playbackDiscardedSamples: 0,
  elapsedMs: 0,
  errors: [],
});

/** Opt-in browser fixture: synthetic capture and zero-valued playback, never a microphone or provider. */
function VoiceAudioHarness() {
  const [rate, setRate] = useState('48000');
  const [duration, setDuration] = useState('30');
  const [view, setView] = useState(initialMetrics);
  const metrics = useRef(initialMetrics());
  const capture = useRef<AudioContext | undefined>(undefined);
  const inputRate = useRef<() => number | undefined>(() => capture.current?.sampleRate);
  const stop = useRef<() => Promise<void>>(async () => {});
  const lastDelivery = useRef(0);
  const processor = useAudioProcessor({
    batchDurationSec: 0.04,
    getInputSampleRate: () => inputRate.current(),
    onProcessedChunk: pcm => {
      const now = performance.now();
      metrics.current.outputSeconds += pcm.length / 48_000;

      if (lastDelivery.current)
        metrics.current.maximumDeliveryGapMs = Math.max(metrics.current.maximumDeliveryGapMs, now - lastDelivery.current);

      lastDelivery.current = now;
    },
    onError: error => {
      metrics.current.errors.push(error.message);
      void stop.current();
    },
  });
  const recorder = useAudioWorkletRecorder({
    continuousDuplex: true,
    onChunk: samples => {
      const sampleRate = inputRate.current();

      if (sampleRate) metrics.current.inputSeconds += samples.length / sampleRate;

      processor.addChunk(samples);
    },
    onError: error => {
      metrics.current.errors.push(error.message);
      void stop.current();
    },
  });

  useEffect(() => () => { void stop.current(); }, []);

  async function start() {
    await stop.current();

    processor.reset();
    metrics.current = initialMetrics();
    lastDelivery.current = 0;
    const measured = metrics.current;
    measured.status = 'Running';
    setView({ ...measured });
    const started = performance.now();
    const NativeOfflineContext = window.OfflineAudioContext;
    window.OfflineAudioContext = class extends NativeOfflineContext {
      createBuffer(channels: number, length: number, sampleRate: number) {
        measured.convertedInputSeconds += length / sampleRate;

        return super.createBuffer(channels, length, sampleRate);
      }

      async startRendering() {
        const began = performance.now();
        measured.conversions++;

        const rendered = await super.startRendering();

        const elapsed = performance.now() - began;
        measured.totalConversionMs += elapsed;
        measured.maximumConversionMs = Math.max(measured.maximumConversionMs, elapsed);

        return rendered;
      }
    };

    const nativeCapture = rate === 'native';
    const context = new AudioContext(nativeCapture ? { sampleRate: 48_000 }
      : rate === 'default' ? undefined : { sampleRate: Number(rate) });
    capture.current = nativeCapture ? undefined : context;
    inputRate.current = nativeCapture ? recorder.getSampleRate : () => capture.current?.sampleRate;
    measured.sourceRate = context.sampleRate;
    measured.inputRate = nativeCapture ? 0 : context.sampleRate;
    const player = new BrowserVoiceAudioPlayer();
    let oscillator: OscillatorNode | undefined;
    let oscillatorStarted = false;
    let worklet: AudioWorkletNode | undefined;
    let playbackTimer: ReturnType<typeof setInterval> | undefined;
    let reportTimer: ReturnType<typeof setInterval> | undefined;
    let finishTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    stop.current = async () => {
      if (stopped) return;

      stopped = true;
      clearInterval(playbackTimer);
      clearInterval(reportTimer);
      clearTimeout(finishTimer);
      recorder.stopRecording();

      if (worklet) {
        worklet.port.onmessage = null;
        worklet.disconnect();
      }

      if (oscillatorStarted) oscillator?.stop();

      oscillator?.disconnect();
      processor.reset();
      capture.current = undefined;
      measured.elapsedMs = performance.now() - started;
      measured.status = measured.errors.length ? 'Failed' : 'Completed';
      const playback = player.report();
      measured.playbackQueuedSamples = playback.queuedSamples;
      measured.playbackDiscardedSamples = playback.discardedSamples;

      await Promise.all([context.close(), player.close()]);

      window.OfflineAudioContext = NativeOfflineContext;
      setView({ ...measured });
    };

    try {
      oscillator = context.createOscillator();
      oscillator.frequency.value = 440;

      if (nativeCapture) {
        const destination = context.createMediaStreamDestination();
        oscillator.connect(destination);
        const getUserMedia = navigator.mediaDevices.getUserMedia;
        // Exercise the actual recorder with a synthetic 48 kHz MediaStream, never the microphone.
        navigator.mediaDevices.getUserMedia = async () => destination.stream;

        try {
          await recorder.startRecording();
          if (stopped) return;

          measured.inputRate = recorder.getSampleRate() ?? 0;
        } finally {
          navigator.mediaDevices.getUserMedia = getUserMedia;
        }
      } else {
        await context.audioWorklet.addModule('/processor.js');
        if (stopped) return;

        worklet = new AudioWorkletNode(context, 'record-processor');
        worklet.port.onmessage = event => {
          const samples = event.data as Float32Array;
          measured.inputSeconds += samples.length / context.sampleRate;
          processor.addChunk(samples);
        };
        oscillator.connect(worklet);
        // RecordProcessor emits no output: the destination is silent but drives the real worklet.
        worklet.connect(context.destination);
      }

      await Promise.all([context.resume(), player.start()]);
      if (stopped) return;

      oscillator.start();
      oscillatorStarted = true;
      let sequence = 0;
      const silentFrame = btoa(String.fromCodePoint(...new Uint8Array(1_920)));
      playbackTimer = setInterval(() => {
        try {
          player.enqueue(silentFrame, sequence++);
          const report = player.report();
          measured.maximumPlaybackQueuedSamples = Math.max(measured.maximumPlaybackQueuedSamples, report.queuedSamples);
        } catch (error) {
          measured.errors.push(error instanceof Error ? error.message : 'Playback failed');
          void stop.current();
        }
      }, 40);
      reportTimer = setInterval(() => {
        measured.elapsedMs = performance.now() - started;
        setView({ ...measured });
      }, 500);
      finishTimer = setTimeout(() => { void stop.current(); }, Number(duration) * 1000);
    } catch (error) {
      measured.errors.push(error instanceof Error ? error.message : 'Startup failed');

      await stop.current();
    }
  }

  return <main style={{ maxWidth: 960, margin: '2rem auto', fontFamily: 'system-ui' }}>
    <h1>Silent voice pipeline qualification</h1>
    <p>Uses the actual capture worklet, conversion hook and PCM playback class. No microphone,
      account, network voice session or audible signal. Keep this tab foreground for the baseline.</p>
    <label>Capture sample rate <select value={rate} onChange={event => setRate(event.target.value)} disabled={view.status === 'Running'}>
      <option value="default">Device default</option><option>48000</option><option>44100</option><option>24000</option>
      <option value="native">Native recorder with 48 kHz synthetic microphone</option>
    </select></label>{' '}
    <label>Duration <select value={duration} onChange={event => setDuration(event.target.value)} disabled={view.status === 'Running'}>
      <option value="10">10 seconds</option><option value="30">30 seconds</option><option value="120">120 seconds</option>
    </select></label>{' '}
    <button onClick={() => { void start(); }} disabled={view.status === 'Running'}>Start silent test</button>{' '}
    <button onClick={() => { void stop.current(); }} disabled={view.status !== 'Running'}>Stop test</button>
    <pre aria-live="polite">{JSON.stringify(view, null, 2)}</pre>
  </main>;
}

createRoot(document.getElementById('root')!).render(<VoiceAudioHarness />);
