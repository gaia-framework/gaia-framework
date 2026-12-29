import { useCallback, useEffect, useRef, useState } from 'react';
import { FiPlay, FiRotateCcw, FiSquare } from 'react-icons/fi';
import type { Direction, Style } from '../../../utils/voice/companionDirection';
import { VoicePresence } from '../../../utils/voice/VoicePresence';
import { useVoiceCallDock } from '../../Chat/Voice/VoiceCallShell';

// Short audition clips. The preview has no director, microphone, chat or model connection.
const samples = {
  calm: { gesture: 'friendlyBob', face: 'Soft', mood: 'serene', delivery: 'light' },
  balanced: { gesture: 'wave', face: 'Happy', mood: 'warm', delivery: 'natural' },
  lively: { gesture: 'jump', face: 'Excited', mood: 'bright', delivery: 'emphatic' },
} satisfies Record<Style, Direction>;

function PreviewCanvas({ style, replay, onFailure }: Readonly<{ style: Style; replay: number; onFailure: () => void }>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pending = useRef<Style | undefined>(style);
  useEffect(() => { pending.current = style; }, [style, replay]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const controller = new AbortController();
    const failed = () => { if (!controller.signal.aborted) onFailure(); };
    void import('../../Chat/Voice/rig/mountRig').then(({ mountRig }) => {
      if (controller.signal.aborted) return;
      // Wait for the worker's first drawn frame. Shader compilation can outlast a gesture.
      const play = mountRig(element, new VoicePresence(), controller.signal, failed, () => {
        const sample = pending.current;
        if (sample && element.dataset.phase) {
          pending.current = undefined;
          play({ ...samples[sample], style: sample });
        }
        return { portrait: false, conversation: true };
      });
    }).catch(failed);
    return () => controller.abort();
  }, [onFailure]);

  return <canvas ref={canvas} />;
}

interface PreviewProps {
  style: Style;
  onStyle: (style: Style) => void;
  still: boolean;
}

export default function CompanionPreview({ style, onStyle, still }: Readonly<PreviewProps>) {
  const activeCall = useVoiceCallDock()?.active;
  const [failed, setFailed] = useState(false);
  const onFailure = useCallback(() => setFailed(true), []);
  const [stopped, setStopped] = useState(false);
  const [replay, setReplay] = useState(0);
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const unavailable = activeCall ? 'Preview paused during your call.'
    : still ? 'Still image selected.'
    : reduced ? 'Your device prefers reduced motion.'
    : failed ? '3D preview unavailable on this device.'
    : undefined;

  return <section className="companion-preview" aria-label="Local preview">
    <div className="companion-preview__stage" aria-hidden="true">
      {!unavailable && !stopped && <PreviewCanvas style={style} replay={replay} onFailure={onFailure} />}
      <img alt="" src={import.meta.env.BASE_URL + 'voice-companion/calm.webp'} draggable={false} />
    </div>
    <div className="companion-preview__options">
      <fieldset id="voice-companion-style">
        <legend>Expressiveness</legend>
        <div className="companion-preview__styles">
          {(['calm', 'balanced', 'lively'] as const).map(value => <label key={value}>
            <input type="radio" className="visually-hidden" name="companion-style" checked={style === value}
              value={value} onChange={() => onStyle(value)} />
            <span>{value === 'calm' ? 'Calm' : value === 'lively' ? 'Lively' : 'Balanced'}</span>
          </label>)}
        </div>
      </fieldset>
      {unavailable ? <span role="status">{unavailable}</span> : <div className="companion-preview__controls">
        <button type="button" onClick={() => setStopped(!stopped)}>
          {stopped ? <><FiPlay aria-hidden="true" /> Play preview</> : <><FiSquare aria-hidden="true" /> Stop preview</>}
        </button>
        {!stopped && <button type="button" onClick={() => setReplay(current => current + 1)}>
          <FiRotateCcw aria-hidden="true" /> Replay
        </button>}
      </div>}
    </div>
  </section>;
}
