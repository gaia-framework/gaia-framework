import { voiceTiming } from '../../../../utils/voice/voiceTiming';
import { ReactionSequence, type Step } from './ReactionSequence';
import type { VoicePresence } from '../../../../utils/voice/VoicePresence';
import type { Direction as MotionCue, Expression } from '../../../../utils/voice/companionDirection';

export type Frame = {
  edge: number;
  dt: number;
  generation: number;
  moodReset: number;
  sound: ReturnType<VoicePresence['read']>;
  reaction?: MotionCue;
  cueId?: number;
  stepPhase?: Step['phase'];
  conversation?: boolean;
  inspection?: { portrait: boolean; hold?: Expression };
};

// Keep mesh decoding, shader compilation, cloth physics and drawing off the
// voice thread. A slow GPU can drop visual frames without queuing any audio.
export function mountRig(
  canvas: HTMLCanvasElement,
  presence: VoicePresence,
  signal: AbortSignal,
  failed: () => void,
  inspect?: (dt: number) => Frame['inspection'] & { paused?: boolean; conversation?: boolean },
  onFirstFrame?: (play: (cue: MotionCue) => void) => void,
) {
  signal.throwIfAborted();
  const surface = canvas.transferControlToOffscreen();
  const worker = new Worker(new URL('./renderer.worker.ts', import.meta.url), { type: 'module' });
  let visible = false,
    available = false;
  let last = 0,
    raf = 0;
  const sequence = new ReactionSequence();
  let expectingMain = false;
  const play = (reaction: MotionCue) => {
    if (expectingMain) voiceTiming('companion.sequence.superseded');
    expectingMain = !inspect;
    sequence.begin(reaction, performance.now(), presence.interrupt);
  };
  let firstFrame = onFirstFrame;
  let cueId = 0;
  let visibleSince: number | undefined;
  let warming = false;
  const render = (now: number) => {
    if (signal.aborted || document.hidden || !visible) return;
    if (!inspect && firstFrame && canvas.clientWidth > 0) {
      visibleSince ??= now;
      if (now - visibleSince > (warming ? 30000 : 12000)) {
        voiceTiming('companion.renderer.timeout');
        failed();
        return;
      }
    }
    if (available && now - last >= 1000 / 32) {
      const edge = Math.min(512, Math.round(canvas.clientWidth * 2));
      const dt = Math.min(0.1, (now - last) / 1000);
      const inspection = edge > 0 ? inspect?.(dt) : undefined;
      if (inspection?.paused) last = now;
      else if (edge > 0) {
        available = false;
        const sound = presence.read();
        const step = sequence.advance(now, presence.interrupt, sound.phase);
        if (expectingMain && (step?.phase === 'main' || !sequence.hasPending)) {
          voiceTiming(step ? 'companion.sequence.main' : 'companion.sequence.interrupted');
          expectingMain = false;
        }
        if (step) {
          canvas.dataset.step = step.phase;
          canvas.dataset.cueId = String(++cueId);
          if (step.phase === 'settle') presence.settle(step.pose);
        }
        worker.postMessage({
          edge, dt,
          sound,
          generation: presence.interrupt,
          moodReset: presence.moodReset,
          inspection,
          conversation: !inspect || inspection?.conversation,
          reaction: step?.pose,
          stepPhase: step?.phase,
          cueId: step ? cueId : undefined,
        } satisfies Frame);
        last = now;
      }
    }
    raf = requestAnimationFrame(render);
  };
  const wake = () => {
    cancelAnimationFrame(raf);
    visibleSince = undefined;
    if (visible && !document.hidden) raf = requestAnimationFrame(render);
  };
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    wake();
  });
  observer.observe(canvas);
  document.addEventListener('visibilitychange', wake);
  worker.onmessage = ({ data }) => {
    if (data.closed) return worker.terminate();
    if (signal.aborted) return;
    if (data.failed) return failed();
    // An acknowledged load gets one longer window. Duplicate messages
    // cannot renew the deadline or enable reactions before the first draw.
    if ((data.loading || data.ready) && !warming) {
      warming = true;
      visibleSince = undefined;
    }
    if (data.loading) return;
    available = true;
    if (data.mood && canvas.dataset.mood !== data.mood) canvas.dataset.mood = data.mood;
    if (data.face && canvas.dataset.face !== data.face) canvas.dataset.face = data.face;
    if (data.delivery && canvas.dataset.delivery !== data.delivery) canvas.dataset.delivery = data.delivery;
    if (data.manner && canvas.dataset.manner !== data.manner) canvas.dataset.manner = data.manner;
    if (data.behavior && canvas.dataset.behavior !== data.behavior) canvas.dataset.behavior = data.behavior;
    if (data.phase && canvas.dataset.phase !== data.phase) canvas.dataset.phase = data.phase;
    if (data.reaction && canvas.dataset.reaction !== data.reaction) canvas.dataset.reaction = data.reaction;
    // The worker's ready message only means the assets loaded. A phase is
    // reported after drawing, including on GPUs with slow shader startup.
    if (data.phase && firstFrame) {
      const notify = firstFrame;
      firstFrame = undefined;
      notify(play);
    }
  };
  worker.onerror = failed;
  signal.addEventListener(
    'abort',
    () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener('visibilitychange', wake);
      worker.postMessage('dispose');
      window.setTimeout(() => worker.terminate(), 400);
    },
    { once: true },
  );
  const url = new URL(import.meta.env.BASE_URL + 'voice-companion/', document.baseURI).href;
  worker.postMessage({ canvas: surface, url }, [surface]);
  return play;
}
