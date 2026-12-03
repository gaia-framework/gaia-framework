import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { open } from 'node:fs/promises';
import type { MachineReleaseEntry } from './MachineAgentReleaseManifest.js';

/** Read an operator-owned tree without following dependency symlinks out of it. */
export class MachineReleaseInventory {
  constructor(private readonly root: string) {}

  read(): Promise<MachineReleaseEntry[]> {
    // The worker performs one complete scan in this process's Linux namespace.
    // A result becomes available only after the worker and its file descriptors close.
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./scanMachineReleaseTree.js', import.meta.url), {
        workerData: this.root, execArgv: [],
      });
      let entries: MachineReleaseEntry[] | undefined;
      let failure: Error | undefined;
      worker.once('message', (result: MachineReleaseEntry[]) => { entries = result; });
      worker.once('error', error => { failure = error; });
      worker.once('exit', code => {
        if (failure || code !== 0 || !entries) reject(failure ?? new Error('Machine release scan did not complete'));
        else resolve(entries);
      });
    });
  }
}

export async function readProtectedReleaseFile(path: string, maximum: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    assertProtectedReleaseFile(info, maximum);
    const bytes = await file.readFile();
    if (bytes.length !== info.size) unsafe();
    return bytes;
  } finally { await file.close(); }
}

export function digest(value: Buffer | string): string { return createHash('sha256').update(value).digest('hex'); }

export function assertProtectedReleaseFile(info: Stats, maximum: number): void {
  protectedMode(info);
  if (!info.isFile() || info.nlink !== 1 || info.size > maximum) unsafe();
}

export function protectedMode(info: Stats): number {
  const mode = info.mode & 0o7777;
  if (info.uid !== 0 || mode & 0o7022) unsafe();
  return mode;
}

function unsafe(): never { throw new Error('Machine release tree is unsafe'); }
