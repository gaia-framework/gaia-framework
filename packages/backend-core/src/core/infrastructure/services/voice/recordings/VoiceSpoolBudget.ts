import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Shared admission budget for the accepting process's recording volume. */
export class VoiceSpoolBudget {
  private used = 0;
  private initialization?: Promise<void>;

  constructor(readonly root: string, private readonly maximum: number) {}

  initialize(): Promise<void> {
    return this.initialization ??= this.load();
  }

  private async load(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });

    for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^(segment|clip)-/.test(entry.name))
        continue;

      for (const name of entry.name.startsWith('clip-') ? ['message.wav'] : ['input.pcm', 'output.pcm']) {
        try {
          this.used += (await fs.lstat(path.join(this.root, entry.name, name))).size;
        }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            throw error;
        }
      }
    }
  }

  reserve(bytes: number): void {
    if (this.used + bytes > this.maximum)
      throw new Error('Voice recording spool is full');

    this.used += bytes;
  }

  release(bytes: number): void {
    this.used = Math.max(0, this.used - bytes);
  }
}
