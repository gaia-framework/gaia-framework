import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createDocument } from 'zod-openapi';
import { CompanionDirector } from '../../../../src/core/application/services/voice/companion/CompanionDirector.js';
import { VoiceCompanionService } from '../../../../src/core/application/services/voice/companion/VoiceCompanionService.js';
import { CompanionDecisions } from '../../../../src/core/application/services/voice/companion/CompanionDecisions.js';
import type { DirectionRequest } from '../../../../src/core/domain/models/voice/CompanionDirection.js';
import type { VoiceSessionRecord } from '../../../../src/core/domain/models/voice/VoiceSession.js';
import { VoiceSessionRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/live/VoiceSessionRouter.js';
import { voiceSessionHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/live/openapi/VoiceSessionRouter.openapi.js';
import { KnexVoiceSessionRepository } from '../../../../src/core/infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';

const route = '/sessions/session/companion-direction';
const input: DirectionRequest = {
  lines: [{ speaker: 'user', text: 'Should we walk or take the train?' }],
  previous: { gesture: 'rest', face: 'Neutral', mood: 'steady' },
  recent: [{ gesture: 'listen', face: 'Attentive' }],
  style: 'balanced',
};
const result = { gesture: 'compare', face: 'Scanning', mood: 'curious', delivery: 'natural', style: 'balanced' } as const;

function unused<T>(): T {
  return new Proxy({}, { get: () => { throw new Error('Unexpected service access'); } }) as T;
}

describe('Voice companion session access and HTTP contract', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  const ajv = new Ajv2020({ strict: false });
  const url = 'https://gaia.example/voice-companion';
  const document = createDocument({ openapi: '3.1.1', info: { title: 'Voice', version: 'test' }, paths: voiceSessionHttpContract.paths });
  ajv.addSchema(document, url);
  const operation = url + '#/paths/~1sessions~1{sessionId}~1companion-direction/post/';
  const validInput = ajv.getSchema(operation + 'requestBody/content/application~1json/schema')!;
  const validOutput = ajv.getSchema(operation + 'responses/200/content/application~1json/schema')!;

  function fixture(authenticated = true) {
    const director = sandbox.createStubInstance(CompanionDirector);
    director.decide.resolves(result);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const session: VoiceSessionRecord = {
      sessionId: 'session', userId: 'owner', conversationId: 'room', ownerId: 'process',
      modelId: 'synthetic/live', voice: 'synthetic', status: 'active', recordingStatus: 'off',
      epoch: 1, generation: 1, contextRevision: 1, startedAt: Date.now(), updatedAt: Date.now(),
      leaseExpiresAt: Date.now() + 120_000, usageComplete: false,
    };
    repository.find.withArgs('session', 'owner').resolves(session);
    const service = new VoiceCompanionService(repository, new CompanionDecisions(director));
    const api = express().use(express.json(), (req, _res, next) => {
      if (authenticated) Object.assign(req, { userId: 'owner' });
      next();
    }, new VoiceSessionRouter(unused(), unused(), unused(), service).router);
    return { api, director, repository, service, session };
  }

  it('passes the authenticated owner and returns only a complete direction from the documented vocabulary', async () => {
    const { api, director, repository } = fixture();
    const response = await request(api).post(route).send(input).expect(200).expect('Cache-Control', 'no-store');
    sinon.assert.calledOnceWithExactly(repository.find, 'session', 'owner');
    sinon.assert.calledOnceWithExactly(director.decide, input, sinon.match.instanceOf(AbortSignal), 'owner', 'room');
    assert.deepEqual(response.body, result);
    assert(validInput(input));
    assert(validOutput(response.body));
    assert(!validOutput({ ...result, face: 'Unknown' }));
    assert(!validOutput({ ...result, prompt: 'unexpected' }));
    assert(!validOutput(input.previous));
  });

  it('rejects unauthenticated, unknown, foreign, disconnected and expired calls before inference', async () => {
    const anonymous = fixture(false);
    await request(anonymous.api).post(route).send(input).expect(401);
    sinon.assert.notCalled(anonymous.repository.find);
    const { api, director, session } = fixture();
    await request(api).post('/sessions/missing/companion-direction').send(input).expect(404);
    session.userId = 'other';
    await request(api).post(route).send(input).expect(404);
    session.userId = 'owner';
    for (const status of ['connecting', 'closing', 'closed', 'failed', 'disconnected'] as const) {
      session.status = status;
      await request(api).post(route).send(input).expect(409);
    }
    session.status = 'active';
    session.leaseExpiresAt = Date.now();
    await request(api).post(route).send(input).expect(409);
    sinon.assert.notCalled(director.decide);
  });

  it('accepts caption-free activity hints and sequences without allowing nested steps', async () => {
    const { api, director } = fixture();
    const hint = { lines: [], activity: 'approval' };
    const step = { ...result, phase: 'lead', gesture: 'listeningAdjustment', face: 'Hesitant', mood: 'optimistic' } as const;
    assert(validInput(hint));
    assert(validInput({ ...input, personalize: true }));
    director.decide.resolves({ ...result, sequence: [step] });
    const response = await request(api).post(route).send(hint).expect(200);
    assert(validOutput(response.body));
    assert.deepEqual(response.body.sequence, [step]);
    assert(!validOutput({ ...result, sequence: [{ ...step, sequence: [step] }] }));
    assert(!validOutput({ ...result, sequence: Array(4).fill(step) }));
  });

  it('rejects unknown fields, non-user context, oversized captions and invalid pose labels in HTTP and OpenAPI', async () => {
    const { api, director, repository } = fixture();
    await request(api).post(route).type('text').send('caption').expect(415);
    for (const invalid of [
      { activity: 'tool' }, { lines: [], activity: 'invented' }, { personalize: 'true' },
      { lines: [], activity: 'completed', personalize: true }, { previous: { ...input.previous, sequence: [] } },
      { lines: [] }, { lines: Array(5).fill(input.lines[0]) }, { lines: [{ speaker: 'assistant', text: 'Hello' }] },
      { lines: [{ speaker: 'user', text: '  ' }] }, { lines: [{ speaker: 'user', text: 'x'.repeat(481) }] },
      { lines: [{ ...input.lines[0], model: 'other' }] }, { model: 'other' }, { userId: 'other' }, { style: 'loud' },
      { previous: { ...input.previous, gesture: 'constructor' } }, { previous: { ...input.previous, mood: 'invented' } },
      { previous: { ...input.previous, delivery: 'invented' } }, { recent: [{ gesture: 'rest', face: 'invalid' }] },
      { recent: Array(5).fill(input.recent![0]) }, { recent: [input.previous] },
    ]) {
      const body = { ...input, ...invalid };
      assert(!validInput(body), JSON.stringify(invalid));
      const response = await request(api).post(route).send(body).expect(422).expect('Cache-Control', 'no-store');
      assert.deepEqual(response.body, { error: 'Invalid voice companion context.' });
    }
    sinon.assert.notCalled(repository.find);
    sinon.assert.notCalled(director.decide);
    const caption = (n: number) => ({ speaker: 'user', text: '😀'.repeat(n) });
    await request(api).post(route).send({ lines: [caption(241)] }).expect(422);
    await request(api).post(route).send({ lines: Array(4).fill(caption(240)), recent: Array(4).fill(input.recent![0]) }).expect(200);
  });

  it('keeps exceptions and invalid responses out of the HTTP result and releases the in-flight lock', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['Date'] });
    const { api, director } = fixture();
    director.decide.onFirstCall().rejects(new Error(input.lines[0].text));
    director.decide.onSecondCall().resolves(undefined);
    director.decide.onThirdCall().resolves(input.previous);
    for (let i = 0; i < 3; i++) {
      const response = await request(api).post(route).send(input).expect(503).expect('Cache-Control', 'no-store');
      assert.deepEqual(response.body, { error: 'Voice companion unavailable.' });
      clock.tick(400);
    }
    await request(api).post(route).send(input).expect(200);
    await request(api).post(route).send(input).expect(429);
  });

  it('bounds usage over a rolling minute and restores capacity at expiry', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['Date'] });
    const { service, director } = fixture();
    const decide = () => service.decide('session', 'owner', input, new AbortController().signal);
    for (let i = 0; i < 30; i++) {
      await decide();
      clock.tick(1000);
    }
    await assert.rejects(decide(), { statusCode: 429 });
    assert.equal(director.decide.callCount, 30);
    clock.tick(30_000);
    assert.deepEqual(await decide(), result);
  });

  it('rejects a second pending request and aborts the provider signal when the client leaves', async () => {
    const { api, director } = fixture();
    let started!: () => void;
    let stopped!: () => void;
    const enter = new Promise<void>(resolve => { started = resolve; });
    const abort = new Promise<void>(resolve => { stopped = resolve; });
    director.decide.callsFake(async (_input, signal) => {
      signal.addEventListener('abort', stopped, { once: true });
      started();
      await abort;
      return undefined;
    });
    // Aborting a Supertest request can skip its automatic server cleanup.
    const server = api.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const pending = request(server).post(route).send(input);
    try {
      pending.end(() => {});
      await enter;
      await request(server).post(route).send(input).expect(429);
      sinon.assert.calledOnce(director.decide);
    } finally {
      pending.abort();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    await abort;
  });
});
