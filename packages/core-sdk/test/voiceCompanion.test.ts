import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VoiceSessionRequestError, VoiceSessionsClient,
  type VoiceCompanionActivity, type VoiceCompanionDirection, type VoiceCompanionDirectionRequest,
} from '../src/index';

const input = {
  lines: [{ speaker: 'user', text: 'Should we walk or take the train?' }],
  previous: { gesture: 'rest', face: 'Neutral', mood: 'steady' },
  recent: [{ gesture: 'listen', face: 'Attentive' }],
  style: 'balanced',
} satisfies VoiceCompanionDirectionRequest;

test('voice companion requests one decision with the active call ID and cancellation signal', async () => {
  const controller = new AbortController();
  const direction: VoiceCompanionDirection = {
    gesture: 'compare', face: 'Scanning', mood: 'curious', delivery: 'natural', style: 'balanced',
  };
  const client = new VoiceSessionsClient({
    async request(path, init) {
      assert.equal(path, '/voice/sessions/room%2Fone%3F/companion-direction');
      assert.equal(init.method, 'POST');
      assert.equal(init.signal, controller.signal);
      assert.equal(new Headers(init.headers).get('content-type'), 'application/json');
      assert.deepEqual(JSON.parse(String(init.body)), input);
      return Response.json(direction);
    },
  });
  assert.deepEqual(await client.decideCompanion('room/one?', input, controller.signal), direction);
});

test('voice companion forwards opt-in personalization and preserves the ordered reaction sequence', async () => {
  const direction: VoiceCompanionDirection = {
    gesture: 'quietCelebration', face: 'Admiration', mood: 'encouraging', delivery: 'natural', style: 'balanced',
    sequence: [
      { phase: 'lead', gesture: 'leanIn', face: 'Concerned', mood: 'engaged', delivery: 'light', style: 'balanced' },
      { phase: 'bridge', gesture: 'realization', face: 'Realization', mood: 'optimistic', delivery: 'light', style: 'balanced' },
      { phase: 'settle', gesture: 'rest', face: 'Proud', mood: 'content', delivery: 'still', style: 'balanced' },
    ],
  };
  const personalized: VoiceCompanionDirectionRequest = {
    ...input, lines: [{ speaker: 'user', text: 'It finally worked!' }], personalize: true,
  };
  const client = new VoiceSessionsClient({
    async request(path, init) {
      assert.equal(path, '/voice/sessions/room/companion-direction');
      assert.deepEqual(JSON.parse(String(init.body)), personalized);
      return Response.json(direction);
    },
  });
  assert.deepEqual(await client.decideCompanion('room', personalized), direction);
});

test('voice companion keeps only the main pose when a previous response includes a sequence', async () => {
  const main = {
    gesture: 'friendlyBob', face: 'KnowingSmile', mood: 'affectionate', delivery: 'natural', style: 'lively',
  } satisfies VoiceCompanionDirection;
  const previous: VoiceCompanionDirection = {
    ...main,
    sequence: [{ phase: 'lead', gesture: 'rest', face: 'SuppressedAmusement', mood: 'amused', delivery: 'still', style: 'lively' }],
  };
  const client = new VoiceSessionsClient({
    async request(_path, init) {
      assert.deepEqual(JSON.parse(String(init.body)), { ...input, previous: main });
      return Response.json(main);
    },
  });
  await client.decideCompanion('room', { ...input, previous });
  assert.equal(previous.sequence?.[0].phase, 'lead');
});

test('voice companion projects full responses and sequence steps to gesture and face history', async () => {
  const direction: VoiceCompanionDirection = {
    gesture: 'quietCelebration', face: 'Admiration', mood: 'encouraging', delivery: 'natural', style: 'balanced',
    sequence: [{ phase: 'lead', gesture: 'leanIn', face: 'Concerned', mood: 'engaged', delivery: 'light', style: 'balanced' }],
  };
  const sent: unknown[] = [];
  const client = new VoiceSessionsClient({
    async request(_path, init) {
      sent.push(JSON.parse(String(init.body)));
      return Response.json(direction);
    },
  });
  const previous = await client.decideCompanion('room', input);
  const recent = [...previous.sequence!, previous];
  const history = [{ gesture: 'leanIn', face: 'Concerned' }, { gesture: 'quietCelebration', face: 'Admiration' }];
  await client.decideCompanion('room', { ...input, recent });
  await client.decideCompanion('room', { activity: 'tool', lines: [], recent });
  assert.deepEqual(sent, [input, { ...input, recent: history }, { activity: 'tool', lines: [], recent: history }]);
  assert.deepEqual(previous, direction);
});

test('voice companion sends only the activity label and empty captions after a personalized turn', async () => {
  const activities: VoiceCompanionActivity[] = [
    'working', 'researching', 'tool', 'approval', 'completed', 'failed', 'cancelled',
  ];
  const sent: unknown[] = [];
  const client = new VoiceSessionsClient({
    async request(path, init) {
      assert.equal(path, '/voice/sessions/room/companion-direction');
      assert.equal(init.method, 'POST');
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ gesture: 'rest', face: 'Attentive', mood: 'focused', delivery: 'still', style: 'balanced' });
    },
  });
  await client.decideCompanion('room', { ...input, personalize: true });
  for (const activity of activities) await client.decideCompanion('room', { activity, lines: [] });
  assert.deepEqual(sent, [{ ...input, personalize: true }, ...activities.map(activity => ({ activity, lines: [] }))]);
});

test('voice companion propagates in-flight cancellation without retrying an activity', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = new VoiceSessionsClient({
    async request(_path, init) {
      calls++;
      assert.equal(init.signal, controller.signal);
      controller.abort();
      init.signal!.throwIfAborted();
      throw new Error('Expected request cancellation');
    },
  });
  await assert.rejects(
    client.decideCompanion('room', { activity: 'approval', lines: [] }, controller.signal),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
});

test('voice companion does not retry or substitute local reactions on failure', async () => {
  for (const status of [401, 403, 404, 409, 415, 422, 429, 500, 503]) {
    let calls = 0;
    const client = new VoiceSessionsClient({
      async request() {
        calls++;
        return new Response('internal detail', { status });
      },
    });
    await assert.rejects(client.decideCompanion('room', input), (error: unknown) =>
      error instanceof VoiceSessionRequestError && error.status === status && !error.message.includes('internal detail'));
    assert.equal(calls, 1);
  }
});
