import { useEffect, useRef, useState } from 'react';
import { FiMic, FiSquare, FiVolume2 } from 'react-icons/fi';
import { inputLevel, openMicrophone } from '../audio/Microphone.ts';

type Check = 'microphone' | 'speaker';

// No speech client or call credentials. Only a local meter consumes mic frames.
export function DeviceCheck() {
  const [checking, setChecking] = useState<Check>();
  const [message, show] = useState('');
  const active = useRef<AbortController | undefined>(undefined);
  const meter = useRef<HTMLMeterElement>(null);

  function stop() {
    active.current?.abort();
    active.current = undefined;
    setChecking(undefined);
    show('');
  }

  useEffect(() => {
    const hide = () => {
      if (document.hidden) stop();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      active.current?.abort();
    };
  }, []);

  async function check(kind: Check) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setChecking(kind);
    show(kind === 'microphone' ? 'Waiting for microphone access…' : 'Playing a quiet test tone…');

    function finish(result: string) {
      if (signal.aborted) return;
      stop();
      show(result);
    }

    try {
      const context = new AudioContext({ sampleRate: 24000 });
      const timeout = window.setTimeout(() => finish('Audio check timed out. Try again.'), 30000);
      signal.addEventListener('abort', () => {
        window.clearTimeout(timeout);
        void context.close().catch(() => undefined);
      });
      await context.resume();
      if (signal.aborted) return;

      if (kind === 'speaker') {
        const tone = context.createOscillator();
        const volume = context.createGain();
        const now = context.currentTime;
        tone.frequency.value = 660;
        volume.gain.setValueAtTime(0, now);
        volume.gain.linearRampToValueAtTime(0.03, now + 0.035);
        volume.gain.linearRampToValueAtTime(0, now + 0.5);
        tone.connect(volume).connect(context.destination);
        tone.onended = () => finish('If you heard no tone, check your output device and volume.');
        tone.start(now);
        tone.stop(now + 0.55);
        return;
      }

      await context.audioWorklet.addModule(new URL('code-microphone.js', document.baseURI));
      if (signal.aborted) return;
      const stream = await openMicrophone();
      const release = () => stream.getTracks().forEach((track) => track.stop());
      if (signal.aborted) return release();
      signal.addEventListener('abort', release);
      const source = context.createMediaStreamSource(stream);
      const capture = new AudioWorkletNode(context, 'code-microphone', { numberOfOutputs: 0 });
      let peak = 0;
      show('Speak for a few seconds and watch the input level.');
      const complete = window.setTimeout(
        () =>
          finish(peak > 0 ? 'Input detected.' : 'No signal detected. Check your microphone and mute switch.'),
        6000,
      );
      const lost = () => finish('Microphone disconnected. Check your audio input.');
      stream.getTracks().forEach((track) => track.addEventListener('ended', lost, { signal }));
      capture.onprocessorerror = lost;
      capture.port.onmessage = ({ data }: { data: Int16Array }) => {
        const value = inputLevel(data);
        peak = Math.max(value, peak);
        if (meter.current) meter.current.value = value;
      };
      signal.addEventListener('abort', () => {
        window.clearTimeout(complete);
        capture.onprocessorerror = null;
        capture.port.onmessage = null;
        capture.port.close();
        source.disconnect();
        capture.disconnect();
      });
      source.connect(capture);
    } catch {
      finish(
        kind === 'microphone'
          ? 'Microphone unavailable. Check your audio input and browser permission.'
          : 'Unable to play audio. Check your output device.',
      );
    }
  }

  return (
    <div className="device-check">
      <div>
        <button
          type="button"
          disabled={checking === 'speaker'}
          onClick={() => (checking === 'microphone' ? stop() : void check('microphone'))}
        >
          {checking === 'microphone' ? (
            <>
              <FiSquare /> Stop test
            </>
          ) : (
            <>
              <FiMic /> Test microphone
            </>
          )}
        </button>
        <button type="button" disabled={!!checking} onClick={() => void check('speaker')}>
          <FiVolume2 /> Test speaker
        </button>
      </div>
      {checking === 'microphone' && <meter ref={meter} aria-label="Microphone input" min={0} max={1} />}
      <p role="status">{message || 'Audio checks run on this device. No recording is saved or sent.'}</p>
    </div>
  );
}
