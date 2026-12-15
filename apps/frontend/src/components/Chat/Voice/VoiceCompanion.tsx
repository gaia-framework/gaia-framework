import { useContext, useEffect, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import { SettingsContext } from '../../../contexts/SettingsContext';
import { AuthContext } from '../../../contexts/AuthContext';
import type { VoicePresence } from '../../../utils/voice/VoicePresence';
import { voiceTiming } from '../../../utils/voice/voiceTiming';
import { VoiceDirector } from '../../../utils/voice/VoiceDirector';
import type { DecideMotion, Style } from '../../../utils/voice/companionDirection';
import { companionPreferences } from '../../../utils/companionPreferences';
import './VoiceCompanion.css';

interface Props {
  presence: VoicePresence;
  decide: DecideMotion;
}

function CompanionStage({ presence, decide, style, still, personalize }: Props & { style: Style; still: boolean; personalize: boolean }) {
  const [unavailable, setUnavailable] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const motion = !reduced && !still && !failed;

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);

  return <>
    {(failed || (motion && unavailable)) && <small role="status">
      {failed ? 'Animation unavailable.' : 'AI reactions unavailable.'} Voice is still active.
    </small>}
    <span className="voice-companion-stage" aria-hidden="true">
      {motion && <CallCanvas key={style + String(personalize) + attempt}
        {...{ presence, decide, style, personalize, attempt, setAttempt, setFailed, setUnavailable }} />}
      <img alt="" src={import.meta.env.BASE_URL + 'voice-companion/calm.webp'} draggable={false} />
    </span>
  </>;
}

// OffscreenCanvas ownership cannot be transferred twice. A transient startup
// failure gets one fresh canvas and worker, with the still visible throughout.
function CallCanvas({ presence, decide, style, personalize, attempt, setAttempt, setFailed, setUnavailable }: Props & {
  style: Style; personalize: boolean; attempt: number;
  setAttempt: (value: number) => void; setFailed: (value: boolean) => void; setUnavailable: (value: boolean) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const controller = new AbortController();
    const { signal } = controller;
    const start = performance.now();
    let drawn = false;
    setUnavailable(false);
    presence.prepare(signal);
    document.addEventListener('visibilitychange', () => { if (document.hidden) presence.clear(); }, { signal });
    const fallback = () => {
      if (signal.aborted) return;
      controller.abort();
      const retry = !drawn && !attempt && !!canvas.transferControlToOffscreen && typeof Worker !== 'undefined';
      voiceTiming('companion.renderer.failed', { retry, drawn, elapsedMs: Math.round(performance.now() - start) });
      if (retry) setAttempt(1);
      else setFailed(true);
    };
    void import('./rig/mountRig').then(({ mountRig }) => {
      if (signal.aborted) return;
      mountRig(canvas, presence, signal, fallback, undefined, play => {
        if (signal.aborted) return;
        drawn = true;
        voiceTiming('companion.renderer.firstFrame', { attempt, elapsedMs: Math.round(performance.now() - start) });
        const detach = presence.attach(new VoiceDirector(decide, direction => {
          if (signal.aborted || document.hidden) return;
          setUnavailable(!direction);
          if (direction) play(direction);
        }, style, personalize));
        signal.addEventListener('abort', detach, { once: true });
      });
    }).catch(fallback);
    return () => controller.abort();
  }, [presence, decide, style, personalize, attempt, setAttempt, setFailed, setUnavailable]);
  return <canvas ref={ref} />;
}

export function VoiceCompanion({ ready, ...props }: Props & { ready: boolean }) {
  const settings = useContext(SettingsContext)?.settings;
  const userId = useContext(AuthContext)?.currentUser?.id;
  const { enabled = true, auto, personalize, style, still } = companionPreferences(settings, userId);
  // Preserve explicit show/hide across a reconnect, but detach the renderer
  // and discard its context until this session is ready again.
  const [choice, setChoice] = useState(() => enabled && auto ? { owner: userId } : null);
  // Turning the feature back on only restores auto-show for new calls.
  useEffect(() => { if (!enabled) setChoice(null); }, [enabled]);
  if (!enabled || !ready) return null;
  const visible = choice !== null && choice.owner === userId;
  const help = 'Animated reactions use recent captions and call activity with the configured AI model. Additional usage applies.';
  return <>
    <Button type="button" className="voice-companion-toggle" aria-label="AI Companion" size="sm" variant="outline-secondary"
      aria-pressed={visible} onClick={() => setChoice(visible ? null : { owner: userId })}
      title={visible ? 'Hide companion' : help} aria-description={visible ? 'Hide companion' : help}>
      <AutoAwesomeOutlined fontSize="small" /><span className="voice-companion-label">AI Companion</span>
    </Button>
    {visible && <CompanionStage {...props} personalize={personalize} style={style} still={still} />}
  </>;
}
