import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const activeRun = new AsyncLocalStorage<string>();

export const withMediaGenerationRun = <T>(runId: string, work: () => T): T => activeRun.run(runId, work);

export interface MediaGenerationEvent {
  id: string;
  runId: string;
  event: 'dispatch' | 'complete' | 'failed' | 'cancelled';
  at: number;
}

/** Install immediately around physical fetch, inside accounting and preparation. */
export function observeMediaGenerationTransport(transport: typeof fetch,
  record: (event: MediaGenerationEvent) => Promise<void>, clock = Date.now): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const runId = activeRun.getStore();

    if (method !== 'POST' || !url.pathname.endsWith('/responses')) return transport(input, init);

    assert(runId, 'Every generation dispatch must be correlated to its executing Run');
    const id = randomUUID();
    let ended = false;
    const finish = async (event: MediaGenerationEvent['event']) => {
      if (ended) return;

      ended = true;
      await record({ id, runId, event, at: clock() });
    };
    const at = clock();

    try {
      // Start the request before awaiting evidence I/O; file writes must not
      // manufacture overlap before an actual dispatch.
      const pending = transport(input, init);
      const dispatched = record({ id, runId, event: 'dispatch', at });
      const [response] = await Promise.all([pending, dispatched]);
      const body = response.body;

      if (!body) {
        await finish(response.ok ? 'complete' : 'failed');
        return response;
      }

      const reader = body.getReader();
      const observed = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await reader.read();

            if (next.done) {
              reader.releaseLock();
              await finish(response.ok ? 'complete' : 'failed');
              controller.close();
            } else controller.enqueue(next.value);
          } catch (error) {
            reader.releaseLock();
            await finish('failed');
            controller.error(error);
          }
        },
        async cancel(reason) {
          try { await reader.cancel(reason); }
          finally { reader.releaseLock(); await finish('cancelled'); }
        },
      }, { highWaterMark: 0 });

      return new Response(observed, { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (error) {
      await finish('failed');
      throw error;
    }
  };
}

/** Require completed physical requests from eight distinct children, not reservations. */
export function measureMediaGenerationOverlap(events: readonly MediaGenerationEvent[], childIds: ReadonlySet<string>) {
  const intervals = completedChildIntervals(events, childIds);
  const overlap = measureIntervalOverlap(intervals);

  assert(overlap.peak >= 8 && overlap.eightOverlapMs >= 1000,
    'Eight distinct child generation requests must physically overlap for at least a second');

  return { ...overlap, completedGenerationRequests: intervals.length };
}

interface GenerationInterval {
  runId: string;
  start: number;
  end: number;
}

function completedChildIntervals(events: readonly MediaGenerationEvent[], childIds: ReadonlySet<string>): GenerationInterval[] {
  const intervals: GenerationInterval[] = [];
  const started = new Map<string, MediaGenerationEvent>();
  const children = events.filter(event => childIds.has(event.runId));

  for (const event of children.filter(event => event.event === 'dispatch')) {
    assert(!started.has(event.id), 'Duplicate physical dispatch identity');
    started.set(event.id, event);
  }
  for (const event of children.filter(event => event.event !== 'dispatch')) {
    const start = started.get(event.id);

    assert(start?.runId === event.runId && event.at >= start.at, 'Invalid physical request interval');
    assert.equal(event.event, 'complete', 'Child generation failed or was cancelled');
    intervals.push({ runId: event.runId, start: start.at, end: event.at });
    started.delete(event.id);
  }
  assert.equal(started.size, 0, 'Unfinished child generation requests');

  return intervals;
}

function measureIntervalOverlap(intervals: readonly GenerationInterval[]) {
  const boundaries = intervals.flatMap(i => [{ runId: i.runId, at: i.start, delta: 1 }, { runId: i.runId, at: i.end, delta: -1 }])
    .sort((a, b) => a.at - b.at || a.delta - b.delta);
  const active = new Map<string, number>();
  let peak = 0;
  let eightSince: number | undefined;
  let eightOverlapMs = 0;

  for (const boundary of boundaries) {
    const count = (active.get(boundary.runId) ?? 0) + boundary.delta;
    if (count === 0) active.delete(boundary.runId);
    else active.set(boundary.runId, count);
    peak = Math.max(peak, active.size);
    if (active.size >= 8 && eightSince === undefined) eightSince = boundary.at;
    if (active.size < 8 && eightSince !== undefined) {
      eightOverlapMs = Math.max(eightOverlapMs, boundary.at - eightSince);
      eightSince = undefined;
    }
  }
  return { peak, eightOverlapMs };
}
