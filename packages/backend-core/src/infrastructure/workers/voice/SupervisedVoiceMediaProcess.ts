import { spawn } from 'node:child_process';
import type { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';

export interface SupervisedVoiceMediaProcess {
  exited: Promise<void>;
  stop(): Promise<void>;
}

/** One qualified child. A failed initial native/runtime startup is surfaced to the API bootstrap. */
export async function launchVoiceMediaProcess(
  file: string,
  args: string[],
  secret: string,
  directory: VoiceMediaWorkerDirectory,
  signal: AbortSignal
): Promise<SupervisedVoiceMediaProcess> {
  signal.throwIfAborted();
  const child = spawn(process.execPath, ['--expose-gc', ...(file.endsWith('.ts') ? ['--import', 'tsx'] : []), file, ...args], {
    windowsHide: true,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, GAIA_VOICE_MEDIA_PROCESS_SECRET: secret },
  });
  let ended = false;
  let stopping: Promise<void> | undefined;
  const exited = new Promise<void>(resolve => child.once('close', () => {
    ended = true;
    directory.clear();
    resolve();
  }));

  const stop = () => stopping ??= (async () => {
    directory.clear();

    if (ended)
      return;
    if (child.connected)
      child.send({ type: 'voice-media-stop' }, () => {});

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        exited,
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, 12000);
        })
      ]);
    }
    finally {
      clearTimeout(timer);

      if (!ended) {
        child.kill();

        await exited;
      }
    }
  })();

  const abort = () => {
    void stop();
  };

  signal.addEventListener('abort', abort, { once: true });
  void exited.then(() => signal.removeEventListener('abort', abort));

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => failed(), 40000);

      const failed = () => {
        clearTimeout(timeout);
        reject(new Error('Voice media worker failed native/runtime startup'));
      };

      child.once('error', failed);
      child.once('exit', failed);
      child.on('message', value => {
        if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'voice-media-ready'
          || !('endpoint' in value) || typeof value.endpoint !== 'string')
          return;

        let url: URL;

        try {
          url = new URL(value.endpoint);
        } catch {
          failed();

          return;
        }
        if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || !url.port || signal.aborted) {
          failed();

          return;
        }

        clearTimeout(timeout);
        child.removeListener('error', failed);
        child.removeListener('exit', failed);
        directory.configure([url.toString()], secret);
        resolve();
      });
    });

    return { exited, stop };
  } catch (error) {
    await stop();

    throw error;
  }
}
