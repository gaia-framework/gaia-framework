import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Frame } from '../src/components/Chat/Voice/rig/mountRig';
import type { Result } from './player';

const frames: Frame[] = [];
const dispose = vi.fn();
const wave = { gesture: 'wave', face: 'Happy', mood: 'warm', style: 'balanced', delivery: 'natural' };
const bridge = () => (window as Window & {
  gaiaCompanion?: { update(data: unknown): void; status(): string; dispose(): void };
}).gaiaCompanion!;
const next = () => vi.advanceTimersByTime(64);

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  dispose.mockClear();
  frames.length = 0;
  document.body.innerHTML = '<img alt=""><script id="model"></script><script id="thread"></script>';
  vi.stubGlobal('Worker', undefined);
  vi.stubGlobal('matchMedia', () => new EventTarget());
  vi.stubGlobal('GaiaScene', {
    player: (report: (result: Result) => void) => ({
      start: () => report({ ready: true }),
      draw: (frame: Frame) => {
        frames.push(frame);
        report({ frame: { phase: frame.sound.phase } });
      },
      dispose,
    }),
  });
  await import('./host');
});

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('native companion bridge', () => {
  it('stays off for still images and releases the scene on pause, resume and teardown', () => {
    bridge().update({ still: true });
    next();
    expect(bridge().status()).toBe('still');
    expect(document.querySelector('canvas')).toBeNull();
    bridge().update({ preview: true });
    next();
    expect(bridge().status()).toBe('ready');
    expect(frames[0].reaction?.gesture).toBe('wave');
    bridge().update({ paused: true });
    expect(dispose).toHaveBeenCalledOnce();
    expect(document.querySelector('canvas')).toBeNull();
    bridge().update({ phase: 'idle' });
    next();
    expect(document.querySelectorAll('canvas')).toHaveLength(1);
    bridge().dispose();
    bridge().update({ preview: true });
    next();
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(document.querySelector('canvas')).toBeNull();
  });

  it('accepts only validated cues and strips extra fields from renderer frames', () => {
    bridge().update({ phase: 'speaking', level: 2, cueId: 1, direction: { ...wave, gesture: 'invalid' } });
    next();
    expect(frames[0].sound.level).toBe(1);
    expect(frames[0].reaction).toBeUndefined();
    const state = { cueId: 1, phase: 'speaking', direction: { ...wave, transcript: 'private' } };
    bridge().update(state);
    next();
    bridge().update(state);
    next();
    expect(frames.filter(f => f.reaction)).toHaveLength(1);
    expect(JSON.stringify(frames)).not.toContain('private');
    bridge().update({ ...state, moodReset: 1 });
    next();
    expect(frames.filter(f => f.reaction)).toHaveLength(2);
  });

  it('keeps the initial greeting when a cold graphics context stalls the next frame', () => {
    let draw: FrameRequestCallback = () => { throw new Error('Expected a scheduled frame'); };
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { draw = callback; return 1; });
    bridge().update({ preview: true });
    next();
    draw(100);
    draw(5200);
    expect(frames.map(frame => frame.reaction?.gesture)).toEqual(['wave', undefined]);
    for (let i = 1; i <= 48; ++i) draw(5200 + i * 100);
    expect(frames.find(f => f.reaction?.gesture === 'typing')).toBeDefined();
  });

  it('drops remaining steps on interruption and clears the speech level', () => {
    bridge().update({ phase: 'speaking', level: .5, cueId: 2,
      direction: { ...wave, sequence: [{ ...wave, gesture: 'rest', phase: 'lead' }] } });
    next();
    expect(frames[0].stepPhase).toBe('lead');
    bridge().update({ phase: 'attend', interrupt: 1, level: .5 });
    vi.advanceTimersByTime(2000);
    expect(frames.at(-1)?.sound).toMatchObject({ phase: 'attend', level: 0 });
    expect(frames.some(f => f.reaction?.gesture === 'wave')).toBe(false);
    bridge().update({ phase: 'idle', interrupt: 1, completed: true });
    next();
    expect(frames.at(-1)?.inspection?.hold).toBe('Soft');
  });
});
