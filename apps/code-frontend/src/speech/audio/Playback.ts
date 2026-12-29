import type { SpeechClip } from '@gaia-framework/code-preview-client';
import { bytes } from '../settings/Preferences';

type Load = (part: number, signal: AbortSignal) => Promise<SpeechClip>;

// One audio owner per workbench. Abort pending requests on stop and prefetch
// at most one segment while the current segment is playing.
export class Playback {
  private current?: AbortController;

  stop() {
    this.current?.abort();
    this.current = undefined;
  }

  async play(load: Load) {
    this.stop();
    const controller = new AbortController();
    this.current = controller;
    const { signal } = controller;
    const context = new AudioContext();
    const release = () => {
      void context.close().catch(() => undefined);
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      await context.resume();
      let clip = await load(0, signal);
      let part = 0;
      while (!signal.aborted) {
        const decoded = await context.decodeAudioData(bytes(clip.audio).buffer);
        if (signal.aborted) break;
        const source = context.createBufferSource();
        source.buffer = decoded;
        source.connect(context.destination);
        const ended = new Promise<void>((resolve) => {
          const finish = () => {
            signal.removeEventListener('abort', finish);
            source.disconnect();
            resolve();
          };
          signal.addEventListener('abort', finish, { once: true });
          source.onended = finish;
          source.start();
        });
        part++;
        const next = part < clip.parts ? load(part, signal).catch(() => undefined) : undefined;
        await ended;
        if (signal.aborted || !next) break;
        const following = await next;
        if (!following) throw new Error('Speech interrupted');
        clip = following;
      }
    } finally {
      if (this.current === controller) this.stop();
    }
  }
}
