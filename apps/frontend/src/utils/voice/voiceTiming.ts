type Fields = {
  sessionId?: string;
  runId?: string;
  commandId?: string;
  entryId?: string;
  epoch?: number;
  generation?: number
} & Record<string, string | number | boolean | undefined>;

const last = new Map<string, number>();
let enabled: boolean | undefined;
const debugEnabled = import.meta.env.VITE_DEBUG_VOICE_TIMING === 'true';

/** Opt-in, content-free observations. Never changes media or React state. */
export function voiceTiming(stage: string, fields: Fields = {}, intervalMs = 0): void {
  try {
    enabled ??= debugEnabled || window.localStorage.getItem('gaia.voiceTiming') === 'true';

    if (!enabled)
      return;

    const now = performance.now();

    if (intervalMs && now - (last.get(stage) ?? -Infinity) < intervalMs)
      return;
    if (last.size >= 64 && !last.has(stage))
      return;

    last.set(stage, now);
    const safe = Object.fromEntries(Object.entries(fields).filter(([key, value]) =>
      typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean'
      || typeof value === 'string' && ['sessionId', 'runId', 'commandId', 'entryId'].includes(key)));
    const detail = {
      stage,
      ...safe,
      observedAt: Date.now(),
      monotonicMs: now,
      timeOrigin: performance.timeOrigin,
      clock: 'browser_monotonic',
    };
    window.dispatchEvent(new CustomEvent('gaia:voice-timing', { detail }));

    if (debugEnabled)
      console.debug('[VoiceTiming]', JSON.stringify(detail));
  } catch { /* Storage restrictions and diagnostics cannot disrupt the call. */ }
}
