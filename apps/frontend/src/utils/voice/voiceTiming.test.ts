import { afterEach, beforeEach, expect, it, vi } from 'vitest';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
});

it('keeps diagnostics off by default', async () => {
    const listener = vi.fn();
    window.addEventListener('gaia:voice-timing', listener);
    (await import('./voiceTiming')).voiceTiming('off');

    expect(listener).not.toHaveBeenCalled();

    window.removeEventListener('gaia:voice-timing', listener);
});

it('redacts content and bounds frequent observations without changing application state', async () => {
    localStorage.setItem('gaia.voiceTiming', 'true');
    const listener = vi.fn();
    window.addEventListener('gaia:voice-timing', listener);
    const { voiceTiming } = await import('./voiceTiming');
    voiceTiming('audio', { sessionId: 's', audio: 'private', bytes: 20 }, 1000);
    voiceTiming('audio', { bytes: 20 }, 1000);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0].detail).toMatchObject({ sessionId: 's', bytes: 20, clock: 'browser_monotonic' });
    expect(listener.mock.calls[0][0].detail.audio).toBeUndefined();

    window.removeEventListener('gaia:voice-timing', listener);
});

it('allows a local Vite diagnostic launch and emits only sanitized timing fields', async () => {
    vi.stubEnv('VITE_DEBUG_VOICE_TIMING', 'true');
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const { voiceTiming } = await import('./voiceTiming');
    voiceTiming('conversation.entry.updated', { sessionId: 's', entryId: 'e', revision: 3, text: 'private', bytes: 20 });

    expect(debug).toHaveBeenCalledTimes(1);
    expect(JSON.parse(debug.mock.calls[0][1])).toMatchObject({ sessionId: 's', entryId: 'e', revision: 3, bytes: 20 });
    expect(debug.mock.calls[0][1]).not.toContain('private');
});

it('preserves event delivery when the optional console sink fails', async () => {
    vi.stubEnv('VITE_DEBUG_VOICE_TIMING', 'true');
    vi.spyOn(console, 'debug').mockImplementation(() => { throw Error('sink'); });
    const listener = vi.fn();
    window.addEventListener('gaia:voice-timing', listener);

    try {
        const { voiceTiming } = await import('./voiceTiming');
        expect(() => voiceTiming('ready')).not.toThrow();
        expect(listener).toHaveBeenCalledTimes(1);
    } finally {
        window.removeEventListener('gaia:voice-timing', listener);
    }
});
