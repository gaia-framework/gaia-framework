import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export type MachineRunProbe = 'effect' | 'finished' | 'unexpected' | 'approved-file' | 'journal' | 'fences' | 'release' | 'restart-agent' | 'kill-workload';
export interface MachineRunFileProbe { exists: boolean; content?: string }

/** Test-only, owner-controlled probes; the supervisor independently authorizes IDs in captured SQL. */
export async function probeMachineRunGuest<T>(workspaceId: string, probe: MachineRunProbe): Promise<T> {
  assert(/^[a-f0-9-]{36}$/.test(workspaceId));
  const id = randomUUID();
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error(`Owned guest ${probe} probe timed out`)), 30_000);
    const finish = (error?: Error, value?: T) => {
      clearTimeout(timeout);
      process.off('message', listener);
      if (error) reject(error); else resolve(value!);
    };
    const listener = (message: unknown) => {
      if (!message || typeof message !== 'object' || !('kind' in message) || message.kind !== 'probe-result'
        || !('id' in message) || message.id !== id) return;
      if ('error' in message) finish(new Error(String(message.error)));
      else if ('value' in message) finish(undefined, message.value as T);
    };
    process.on('message', listener);
    process.send!({ kind: 'probe', id, workspaceId, probe });
  });
}
