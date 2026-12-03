import assert from 'node:assert/strict';
import {
  measureMediaGenerationOverlap,
  observeMediaGenerationTransport,
  withMediaGenerationRun,
  type MediaGenerationEvent,
} from '../../acceptance/runs/media/RunMediaTransportObservation.ts';

describe('Physical media qualification request evidence', () => {
  it('records dispatch immediately but completion only after the response body ends', async () => {
    const events: MediaGenerationEvent[] = [];
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    let now = 1;
    const transport = observeMediaGenerationTransport(async () => new Response(new ReadableStream({
      start(controller) { body = controller; },
    })), async event => { events.push(event); }, () => now);
    const response = await withMediaGenerationRun('child', () => transport('https://example.test/responses', { method: 'POST' }));

    assert.deepEqual(events.map(event => event.event), ['dispatch']);
    const consumed = response.text();

    body!.enqueue(new TextEncoder().encode('accepted'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.length, 1);
    now = 2001;
    body!.close();

    assert.equal(await consumed, 'accepted');
    assert.deepEqual(events.map(event => [event.runId, event.event, event.at]), [
      ['child', 'dispatch', 1], ['child', 'complete', 2001],
    ]);
  });

  it('keeps concurrent Run identities separate and excludes counting requests', async () => {
    const events: MediaGenerationEvent[] = [];
    const transport = observeMediaGenerationTransport(async () => new Response('ok'), async event => { events.push(event); });

    await transport('https://example.test/responses/input_tokens', { method: 'POST' });
    await Promise.all(['one', 'two'].map(id => withMediaGenerationRun(id, async () => {
      await new Promise(resolve => setImmediate(resolve));
      const response = await transport('https://example.test/responses', { method: 'POST' });

      await response.text();
    })));

    assert.equal(events.length, 4);
    for (const id of ['one', 'two']) {
      const paired = events.filter(event => event.runId === id);

      assert.deepEqual(paired.map(event => event.event), ['dispatch', 'complete']);
      assert.equal(paired[0].id, paired[1].id);
    }
    await assert.rejects(transport('https://example.test/responses', { method: 'POST' }), /correlated/);
  });

  it('records cancellations and body failures without turning them into completion', async () => {
    const events: MediaGenerationEvent[] = [];
    let cancelled = false;
    const transport = observeMediaGenerationTransport(async () => new Response(new ReadableStream({
      cancel() { cancelled = true; },
    })), async event => { events.push(event); });
    const response = await withMediaGenerationRun('child', () => transport('https://example.test/responses', { method: 'POST' }));

    await response.body!.cancel();
    assert.equal(cancelled, true);
    assert.deepEqual(events.map(event => event.event), ['dispatch', 'cancelled']);

    const failure = new Error('transport interrupted');
    const broken = observeMediaGenerationTransport(async () => new Response(new ReadableStream({
      pull(controller) { controller.error(failure); },
    })), async event => { events.push(event); });
    const rejected = await withMediaGenerationRun('child', () => broken('https://example.test/responses', { method: 'POST' }));

    await assert.rejects(rejected.text(), error => error === failure);
    assert.equal(events.at(-1)?.event, 'failed');
  });

  const children = new Set(Array.from({ length: 8 }, (_, i) => `child-${i}`));
  const intervals = (serial = false, sameChild = false): MediaGenerationEvent[] => [...children].flatMap((runId, i) => {
    const start = serial ? i * 2000 : i;

    return [
      { id: String(i), runId: sameChild ? 'child-0' : runId, event: 'dispatch', at: start },
      { id: String(i), runId: sameChild ? 'child-0' : runId, event: 'complete', at: start + 1500 },
    ];
  });

  it('requires eight distinct physical requests with sustained overlap', () => {
    assert.deepEqual(measureMediaGenerationOverlap(intervals(), children), {
      peak: 8, eightOverlapMs: 1493, completedGenerationRequests: 8,
    });
    assert.throws(() => measureMediaGenerationOverlap([], children), /physically overlap/);
    assert.throws(() => measureMediaGenerationOverlap(intervals(true), children), /physically overlap/);
    assert.throws(() => measureMediaGenerationOverlap(intervals(false, true), children), /physically overlap/);
    assert.throws(() => measureMediaGenerationOverlap(intervals().slice(0, -1), children), /Unfinished/);
  });
});
