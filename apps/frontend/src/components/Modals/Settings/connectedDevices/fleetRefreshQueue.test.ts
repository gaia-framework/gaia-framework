import { describe, expect, it } from 'vitest';
import { enqueueFleetRead } from './fleetRefreshQueue';

describe('fleet read queue', () => {
  it('runs a queued fresh read even if the older read fails', async () => {
    const queue = { current: null as Promise<void> | null };
    const calls: string[] = [];
    let rejectOlder!: (error: Error) => void;
    const older = enqueueFleetRead(queue, () => {
      calls.push('older');
      return new Promise<void>((_resolve, reject) => { rejectOlder = reject; });
    }).catch(() => undefined);
    const fresh = enqueueFleetRead(queue, () => {
      calls.push('fresh');
      return Promise.resolve();
    });
    await Promise.resolve();
    expect(calls).toEqual(['older']);

    rejectOlder(new Error('read unavailable'));
    await older;
    await fresh;
    expect(calls).toEqual(['older', 'fresh']);
    expect(queue.current).toBeNull();
  });
});
