import { ReactionSequence } from '../src/components/Chat/Voice/rig/ReactionSequence';
import { copyPerformance, speechTone, validDirection, type Direction, type Style } from '../src/utils/voice/companionDirection';
import type { Frame } from '../src/components/Chat/Voice/rig/mountRig';
import type { Assets, Result, player } from './player';

declare const GaiaScene: { player: typeof player };
type Snapshot = {
  phase?: Frame['sound']['phase'];
  level?: number;
  style?: Style;
  still?: boolean;
  paused?: boolean;
  completed?: boolean;
  interrupt?: number;
  moodReset?: number;
  direction?: Direction;
  cueId?: string | number;
  preview?: boolean;
};
type View = 'loading' | 'still' | 'failed' | 'ready' | 'paused';
type Host = Window & {
  chrome?: { webview?: EventTarget };
  gaiaCompanion?: { update: (state: Snapshot) => void; status: () => View; dispose: () => void };
};

const host = window as Host;
const poster = document.querySelector('img')!;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const samples: Direction[] = [
  { gesture: 'wave', face: 'Happy', mood: 'warm' },
  { gesture: 'typing', face: 'Focused', mood: 'focused' },
  { gesture: 'quietCelebration', face: 'Proud', mood: 'proud' },
  { gesture: 'rest', face: 'Soft', mood: 'content', delivery: 'still' },
];
let view: View = 'loading';
let state: Snapshot = {};
let disposed = false;
let started = false;
let frameId = 0;
let lastCue: string | number | undefined;
let pending: Direction | undefined;
let generation = 0;
let moodReset = 0;
let ticket = 0;
let demoRemaining = 0;
let demoIndex = 0;
let sequence = new ReactionSequence();
let stopScene: (() => void) | undefined;

function stop(next: View) {
  ++ticket;
  stopScene?.();
  stopScene = undefined;
  poster.hidden = false;
  view = next;
  demoIndex = demoRemaining = 0;
  sequence = new ReactionSequence();
  pending = undefined;
}

function start(workerMode = !!HTMLCanvasElement.prototype.transferControlToOffscreen && typeof Worker === 'function') {
  const id = ++ticket;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);
  let raf = 0;
  let previous = 0;
  let canDraw = false;
  let mood: Direction['mood'] | undefined;
  let reset = moodReset;
  let worker: Worker | undefined;
  let local: ReturnType<typeof player> | undefined;
  let url: string | undefined;
  const fallback = () => {
    if (ticket !== id) return;
    stop(workerMode ? 'loading' : 'failed');
    if (workerMode) start(false);
  };
  // The WebView process can render the same scene directly on devices without
  // transferable WebGL canvases. Neither renderer runs in the native audio loop.
  const report = (result: Result) => {
    if (ticket !== id) return;
    if (result.error) { fallback(); return; }
    if (result.frame) {
      for (const [key, value] of Object.entries(result.frame)) {
        if (typeof value === 'string' && canvas.dataset[key] !== value) canvas.dataset[key] = value;
      }
      poster.hidden = true;
      canvas.style.visibility = 'visible';
      view = 'ready';
    }
    canDraw = true;
    raf = requestAnimationFrame(draw);
  };

  function draw(now: number) {
    if (!canDraw || id !== ticket) return;
    const edge = Math.min(512, Math.round(Math.min(innerWidth, innerHeight) * 2));
    if (!edge || now - previous < 1000 / (workerMode ? 32 : 25)) {
      raf = requestAnimationFrame(draw);
      return;
    }
    // Use the rig clock for the settings loop. Shader warm-up can consume an
    // entire wall-clock cue on a cold GPU before its first pose is visible.
    const dt = Math.min(.1, (now - previous) / 1000);
    if (state.preview && (demoRemaining -= dt) <= 0) {
      const sample = samples[demoIndex++ % samples.length];
      pending = { ...sample, style: state.style, delivery: sample.delivery ??
        (state.style === 'calm' ? 'light' : state.style === 'lively' ? 'emphatic' : 'natural') };
      demoRemaining = 4.5;
    }
    if (pending) {
      sequence.begin(pending, now, generation);
      pending = undefined;
    }
    const phase = state.phase ?? 'idle';
    const step = sequence.advance(now, generation, phase);
    if (reset !== moodReset) {
      reset = moodReset;
      mood = undefined;
    }
    if (step) mood = step.pose.mood;
    const frame: Frame = {
      edge, dt, generation, moodReset,
      inspection: { portrait: false, hold: state.completed ? 'Soft' : undefined },
      sound: { phase, level: phase === 'speaking' ? state.level ?? 0 : 0, tone: speechTone(mood) },
      conversation: true, reaction: step?.pose, cueId: step ? ++frameId : undefined, stepPhase: step?.phase,
    };
    previous = now;
    canDraw = false;
    if (worker) worker.postMessage(frame);
    else local?.draw(frame);
  }

  stopScene = () => {
    cancelAnimationFrame(raf);
    if (url) URL.revokeObjectURL(url);
    if (worker) {
      const current = worker;
      current.onerror = null;
      current.onmessage = e => { if (e.data.closed) current.terminate(); };
      current.postMessage('stop');
      setTimeout(() => current.terminate(), 400);
    }
    local?.dispose();
    canvas.remove();
  };
  try {
    const assets: Assets = {
      model: document.getElementById('model')!.textContent!,
      thread: document.getElementById('thread')!.textContent!,
    };
    if (workerMode) {
      const source = document.getElementById('player')!.textContent!;
      url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
      worker = new Worker(url);
      worker.onmessage = event => report(event.data);
      worker.onerror = fallback;
      const surface = canvas.transferControlToOffscreen();
      worker.postMessage({ canvas: surface, assets }, [surface]);
    } else {
      local = GaiaScene.player(report);
      void local.start(canvas, assets);
    }
  } catch { fallback(); }
}

function reconcile() {
  if (!started || disposed) return;
  const target = state.still || reduced.matches ? 'still' : state.paused || document.hidden ? 'paused' : undefined;
  if (target) {
    if (view !== target) stop(target);
  } else if (!stopScene && view !== 'failed') {
    view = 'loading';
    start();
  }
}

function update(data: Snapshot) {
  if (disposed || !data || typeof data !== 'object') return;
  if (data.interrupt !== state.interrupt || data.moodReset !== state.moodReset || !!state.preview !== !!data.preview) {
    generation++;
    if (data.moodReset !== state.moodReset) {
      moodReset++;
      lastCue = undefined;
    }
    pending = undefined;
    demoRemaining = demoIndex = 0;
  }
  state = {
    phase: data.phase && ['idle','busy','speaking','attend'].includes(data.phase) ? data.phase : 'idle',
    style: data.style === 'calm' || data.style === 'lively' ? data.style : 'balanced',
    level: Number.isFinite(data.level) ? Math.max(0, Math.min(1, data.level!)) : 0,
    preview: data.preview === true, completed: data.completed === true,
    paused: data.paused === true, still: data.still === true, interrupt: data.interrupt, moodReset: data.moodReset,
  };
  reconcile();
  if (state.preview || view === 'still' || view === 'paused' || view === 'failed') return;
  if (data.cueId !== undefined && data.cueId !== lastCue && validDirection(data.direction)) {
    pending = copyPerformance(data.direction);
    pending.style ??= state.style;
    lastCue = data.cueId;
  }
}

const message = (event: Event) => update((event as MessageEvent).data);
function dispose() {
  if (disposed) return;
  disposed = true;
  document.removeEventListener('visibilitychange', reconcile);
  reduced.removeEventListener('change', reconcile);
  host.chrome?.webview?.removeEventListener('message', message);
  stop('paused');
}
host.gaiaCompanion = Object.freeze({ update, status: () => view, dispose });
host.chrome?.webview?.addEventListener('message', message);
document.addEventListener('visibilitychange', reconcile);
reduced.addEventListener('change', reconcile);
window.addEventListener('pagehide', dispose, { once: true });
requestAnimationFrame(() => { started = true; reconcile(); });
