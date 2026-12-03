import { Worker } from 'node:worker_threads';

type Encoded = { wav: Buffer; samples: number };

interface Job {
  directory: string;
  channels: 1 | 2;
  resolve(value: Encoded): void;
  reject(error: Error): void;
}

interface Slot {
  worker: Worker;
  job?: Job;
  timeout?: ReturnType<typeof setTimeout>
}

/** Bounded, process-local encoding pool. Queued jobs contain paths, not PCM; idle threads do not hold process exit. */
class VoiceWavEncoder {
  private readonly waiting: Job[] = [];
  private readonly slots = new Set<Slot>();

  encode(directory: string, channels: 1 | 2): Promise<Encoded> {
    if (this.waiting.length >= 64)
      return Promise.reject(new Error('Voice encoding capacity exceeded'));

    return new Promise((resolve, reject) => {
      this.waiting.push({
        directory,
        channels,
        resolve,
        reject
      });
      this.dispatch();
    });
  }

  private dispatch(): void {
    while (this.waiting.length) {
      const slot = [...this.slots].find(candidate => !candidate.job) ?? (this.slots.size < 2 ? this.create() : undefined);

      if (!slot)
        return;

      slot.job = this.waiting.shift()!;
      slot.worker.ref();
      slot.timeout = setTimeout(() => this.fail(slot, new Error('Voice WAV encoding deadline exceeded')), 10_000);

      try {
        slot.worker.postMessage({ directory: slot.job.directory, channels: slot.job.channels });
      }
      catch {
        this.fail(slot, new Error('Voice encoder could not accept the job'));
      }
    }
  }

  private create(): Slot {
    // Production uses compiled JS; Node 24 also supports erasable TS in source-based repository checks.
    const file = import.meta.url.endsWith('.ts') ? './VoiceWavEncoderWorker.ts' : './VoiceWavEncoderWorker.js';
    const slot: Slot = { worker: new Worker(new URL(file, import.meta.url), { execArgv: [] }) };
    this.slots.add(slot);
    slot.worker.on('message', (result: { bytes?: ArrayBuffer; samples?: number; error?: string }) => {
      const job = slot.job;

      if (!job)
        return;

      clearTimeout(slot.timeout);
      slot.job = undefined;

      if (!(result.bytes instanceof ArrayBuffer) || result.bytes.byteLength > 5_760_044
        || !Number.isSafeInteger(result.samples) || result.samples! < 0)
        job.reject(new Error('Voice WAV encoding failed'));
      else
        job.resolve({ wav: Buffer.from(result.bytes), samples: result.samples! });

      slot.worker.unref();
      this.dispatch();
    });
    slot.worker.on('error', () => this.fail(slot, new Error('Voice encoder stopped unexpectedly')));
    slot.worker.on('exit', () => this.fail(slot, new Error('Voice encoder exited')));
    slot.worker.unref();

    return slot;
  }

  private fail(slot: Slot, error: Error): void {
    if (!this.slots.delete(slot))
      return;

    clearTimeout(slot.timeout);
    slot.job?.reject(error);
    slot.job = undefined;
    void slot.worker.terminate();
    this.dispatch();
  }
}

const encoder = new VoiceWavEncoder();

export const encodeVoiceWav = (directory: string, channels: 1 | 2): Promise<Encoded> => encoder.encode(directory, channels);
