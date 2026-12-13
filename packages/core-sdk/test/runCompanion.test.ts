import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiClientError, RunsClient, type RunCompanionDirectionRequest, type VoiceCompanionDirection,
} from '../src/index';

const pose: VoiceCompanionDirection = {
  gesture: 'lookUp', face: 'Focused', mood: 'engaged', delivery: 'light', style: 'balanced',
};

test('runs.decideCompanion sends only a bounded pose shape and preserves ordered steps', async () => {
  const signal = new AbortController().signal;
  const prior = { ...pose, sequence: [{ ...pose, phase: 'lead' as const }] };
  const client = new RunsClient({
    async request(path, init, token) {
      assert.equal(path, '/runs/run%2Fone%3F/companion/decisions');
      assert.equal(init?.signal, signal);
      assert.equal(init?.method, 'POST');
      assert.equal(token, 'test');
      assert.equal(new Headers(init?.headers).get('content-type'), 'application/json');
      assert.deepEqual(JSON.parse(String(init?.body)), {
        dialogue: true, personalize: true, previous: pose, recent: [{ gesture: 'lookUp', face: 'Focused' }],
      });
      return Response.json(prior);
    },
  });
  const input = { dialogue: true, personalize: true, previous: prior, recent: [prior] } satisfies RunCompanionDirectionRequest;
  assert.deepEqual(await client.decideCompanion('run/one?', input, { signal, token: 'test' }), prior);
});

test('activity decisions exclude dialogue, propagate cancellation and expose status', async () => {
  const client = new RunsClient({
    async request(_, init) {
      init?.signal?.throwIfAborted();
      assert.deepEqual(JSON.parse(String(init?.body)), { activity: 'approval', style: 'calm' });
      return Response.json({ error: 'Run not found.' }, { status: 404 });
    },
  });
  const request = { activity: 'approval' as const, style: 'calm' as const, lines: ['never sent'] };
  await assert.rejects(client.decideCompanion('missing', request),
    (error: unknown) => error instanceof ApiClientError && error.status === 404);
  await assert.rejects(client.decideCompanion('cancelled', request, { signal: AbortSignal.abort() }),
    { name: 'AbortError' });
});
