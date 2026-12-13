import { useEffect, useLayoutEffect, useState } from 'react';
import type { RunChatService } from '../../../services/RunChatService';
import type { CompanionPreferences } from '../../../types';
import { VoicePresence } from '../../../utils/voice/VoicePresence';
import type { Direction } from '../../../utils/voice/companionDirection';
import type { RunDirection } from './RunDirection';
import type { Work } from './activity';

// The shared rig already has quiet working, attending and resting states.
// No synthesized audio, gesture lookup table or language rules.
class WorkPresence extends VoicePresence {
  phase: 'busy' | 'idle' | 'attend' = 'idle';
  completed?: string;
  override read(): ReturnType<VoicePresence['read']> {
    return { phase: this.phase, level: 0, tone: 'explain' };
  }
}

interface Props {
  work: Work;
  preferences: CompanionPreferences;
  director: RunDirection;
  service: RunChatService;
  inline: boolean;
  relaxed: (runId: string) => void;
}

function MovingStage({ work, preferences, director, service, inline, relaxed, fallback }: Props & { fallback: (failed: boolean) => void }) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [presence] = useState(() => new WorkPresence());
  const [play, setPlay] = useState<(cue: Direction) => void>();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!canvas) return;
    const controller = new AbortController();
    const fail = () => { if (!controller.signal.aborted) fallback(true); };
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(canvas);
    void import('../Voice/rig/mountRig').then(({ mountRig }) => {
      if (controller.signal.aborted) return;
      // Wait for a frame painted by the worker. Slow shader startup or
      // an unavailable GPU should not waste a paid decision.
      let drawn = false;
      let settled: string | undefined;
      const animate = mountRig(canvas, presence, controller.signal, fail, () => {
        if (!drawn && canvas.dataset.phase) {
          drawn = true;
          setPlay(() => animate);
        }
        // Let an authored gesture land before the inline card folds away.
        const id = presence.completed;
        if (id && id !== settled && canvas.dataset.reaction === 'rest' && canvas.dataset.face === 'Soft') {
          settled = id;
          relaxed(id);
        }
        return { portrait: false, conversation: true, hold: id ? 'Soft' : undefined };
      });
    }).catch(fail);
    return () => {
      controller.abort();
      observer.disconnect();
      director.stop();
    };
  }, [canvas, presence, director, fallback, relaxed]);

  useLayoutEffect(() => {
    presence.clear();
    director.stop();
  }, [work.runId, preferences.text, preferences.personalize, preferences.style, presence, director]);

  const { phase } = work;
  useLayoutEffect(() => {
    presence.completed = phase === 'completed' ? work.runId : undefined;
    presence.phase = phase === 'approval' ? 'attend'
      : phase === 'working' || phase === 'tool' || phase === 'researching' ? 'busy' : 'idle';
    if (['approval', 'cancelled', 'cancelling', 'detached', 'failed', 'waiting_for_budget', 'waiting_for_recovery'].includes(phase)) presence.clear();
  }, [phase, work.runId, presence]);

  useEffect(() => {
    if (!visible || !inline || !play) { director.stop(); return; }
    director.update(work, preferences, (id, input, signal) => service.decideCompanion(id, input, signal), play);
  }, [visible, inline, play, director, service, work, preferences]);

  return <canvas ref={setCanvas} />;
}

export function RunStage(props: Props) {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const motion = !props.preferences.still && !failed && !reduced && typeof IntersectionObserver !== 'undefined';
  const { work, relaxed } = props;
  useEffect(() => {
    if (!motion && work.phase === 'completed') relaxed(work.runId);
  }, [motion, work.phase, work.runId, relaxed]);
  return <span className="run-companion-stage" aria-hidden="true">
    <img src={import.meta.env.BASE_URL + 'voice-companion/calm.webp'} alt="" draggable={false} />
    {motion && <MovingStage {...props} fallback={setFailed} />}
  </span>;
}
