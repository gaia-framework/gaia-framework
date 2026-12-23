import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createDocument } from 'zod-openapi';
import { CompanionDirector } from '../../../../src/core/application/services/voice/companion/CompanionDirector.js';
import { CompanionPersonality } from '../../../../src/core/application/services/voice/companion/CompanionPersonality.js';
import { ContextScopeResolverImpl } from '../../../../src/core/application/services/projects/ContextScopeResolverImpl.js';
import { ConversationRepositoryImpl } from '../../../../src/core/infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js';
import { KnexProjectRepository } from '../../../../src/core/infrastructure/persistence/repositories/projects/KnexProjectRepository.js';
import { CompanionDecisions } from '../../../../src/core/application/services/voice/companion/CompanionDecisions.js';
import { VoiceCompanionService } from '../../../../src/core/application/services/voice/companion/VoiceCompanionService.js';
import { RunCompanionService } from '../../../../src/core/application/services/runs/RunCompanionService.js';
import { RunsRouter } from '../../../../src/core/infrastructure/api/v1/routers/runs/RunsRouter.js';
import { runsContract } from '../../../../src/core/infrastructure/api/v1/routers/runs/openapi/RunsRouter.openapi.js';
import { writeSecurity } from '../../../../src/shared/http/openapi/contractHelpers.js';
import type { Run } from '../../../../src/core/domain/models/runs/Run.js';
import type { Message } from '../../../../src/core/domain/models/messages/Message.js';

const route = '/run/companion/decisions';
const pose = { gesture: 'lookUp', face: 'Focused', mood: 'engaged', delivery: 'light', style: 'balanced' } as const;
const activity = { activity: 'researching', style: 'balanced' };
const optIn = { dialogue: true, personalize: true };

function unused<T>(): T {
  return new Proxy({}, { get: () => { throw new Error('Unexpected service access'); } }) as T;
}

describe('Run companion authorization and wire contract', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  const operation = runsContract.paths['/{runId}/companion/decisions'];
  const ajv = new Ajv2020({ strict: false });
  const url = 'https://gaia.example/run-companion';
  ajv.addSchema(createDocument({
    openapi: '3.1.1', info: { title: 'Run companion', version: 'test' },
    paths: { '/reaction': operation },
  }), url);
  const base = url + '#/paths/~1reaction/post/';
  const validInput = ajv.getSchema(base + 'requestBody/content/application~1json/schema')!;
  const validOutput = ajv.getSchema(base + 'responses/200/content/application~1json/schema')!;

  function fixture(authenticated = true, actualDirector?: CompanionDirector) {
    const director = sandbox.createStubInstance(CompanionDirector);
    director.decide.resolves(pose);
    const run: Run = {
      id: 'run', conversationId: 'room', userId: 'owner', status: 'running', triggerMessageId: 'start',
      createdAt: new Date(), updatedAt: new Date(), engineType: 'native', origin: 'interactive',
    };
    const trigger: Message = {
      id: 'start', conversationId: 'room', role: 'user', content: [
        { type: 'text', text: 'I did it!' }, { type: 'image', mediaId: 'private' },
        { type: 'reasoning_text', text: 'hidden reasoning' },
      ],
    };
    const getById = sandbox.stub().withArgs('run').resolves(run);
    const getConversation = sandbox.stub().resolves({ id: 'room', userId: 'owner', title: 'private' });
    const getMessage = sandbox.stub().resolves(trigger);
    const decisions = new CompanionDecisions(actualDirector ?? director);
    const service = new RunCompanionService({ getById }, { getConversation }, { getMessage }, decisions);
    const api = express().use(express.json(), (req, _res, next) => {
      if (authenticated) Object.assign(req, { userId: 'owner' });
      next();
    }, new RunsRouter(unused(), unused(), service, unused()).router);
    return { api, director, decisions, getById, getConversation, getMessage, run, trigger };
  }

  it('uses write authentication and accepts only mutually exclusive, bounded contexts', async () => {
    assert.deepEqual(operation?.post?.security, writeSecurity);
    const { api, director } = fixture();
    await request(api).post(route).type('text').send('not json').expect(415);
    for (const invalid of [
      {}, { dialogue: false }, { activity: 'invented' }, { ...activity, lines: [] }, { ...activity, personalize: true },
      { ...activity, ...optIn }, { ...optIn, text: 'hello' }, { ...optIn, model: 'other' },
      { ...optIn, runScope: { projectId: 'caller-chosen', fresh: false } },
      { ...activity, previous: { ...pose, sequence: [] } }, { ...optIn, recent: Array(5).fill({ gesture: 'rest', face: 'Soft' }) },
    ]) {
      assert(!validInput(invalid));
      await request(api).post(route).send(invalid).expect(422);
    }
    sinon.assert.notCalled(director.decide);
  });

  it('checks both the Run and conversation owner before reading the user message', async () => {
    const anonymous = fixture(false);
    await request(anonymous.api).post(route).send(activity).expect(401);
    sinon.assert.notCalled(anonymous.getById);
    const { api, run, getMessage, getConversation, director } = fixture();
    await request(api).post('/missing/companion/decisions').send(activity).expect(404);
    run.userId = 'someone';
    await request(api).post(route).send(optIn).expect(404);
    sinon.assert.notCalled(getConversation);
    run.userId = 'owner';
    getConversation.resolves(null);
    await request(api).post(route).send(optIn).expect(404);
    sinon.assert.calledOnceWithExactly(getConversation, { userId: 'owner', id: 'room' });
    sinon.assert.notCalled(getMessage);
    sinon.assert.notCalled(director.decide);
  });

  it('rejects an owned run whose conversation belongs to another user before reading text', async () => {
    const { api, getConversation, getMessage, director } = fixture();
    getConversation.resolves({ id: 'room', userId: 'another-owner' });
    await request(api).post(route).send(optIn).expect(404);
    sinon.assert.calledOnceWithExactly(getConversation, { userId: 'owner', id: 'room' });
    sinon.assert.notCalled(getMessage);
    sinon.assert.notCalled(director.decide);
  });

  it('rejects dialogue after an owned conversation moves to a different project', async () => {
    const { api, run, getConversation, getMessage, director } = fixture();
    run.projectId = 'original-project';
    getConversation.resolves({ id: 'room', userId: 'owner', projectId: 'other-project' });
    await request(api).post(route).send(optIn).expect(409);
    sinon.assert.notCalled(getMessage);
    sinon.assert.notCalled(director.decide);
  });

  for (const moveAt of ['trigger', 'profile', 'never']) {
    it(`keeps a completed Run's trigger and personality in the same project (move at ${moveAt})`, async () => {
      const conversations = sandbox.createStubInstance(ConversationRepositoryImpl);
      const projects = sandbox.createStubInstance(KnexProjectRepository);
      let projectId = 'original-project';
      const room = () => ({ id: 'room', userId: 'owner', title: 'Chat', model: 'fixture', projectId });
      conversations.getConversationById.callsFake(async () => room());
      projects.get.callsFake(async (id, userId) => ({
        id, userId, name: id, instructions: '', pinned: false, revision: 1, memoryMode: 'project-only',
        createdAt: new Date(), updatedAt: new Date(),
      }));
      const explicitPreferences = sandbox.stub().callsFake(async () => {
        if (moveAt === 'profile') projectId = 'other-project';
        return [{ content: 'Gentle encouragement.' }];
      });
      const personality = new CompanionPersonality(
        new ContextScopeResolverImpl(conversations, projects), { explicitPreferences, list: sandbox.stub().resolves([]) },
        { companionTraits: sandbox.stub().resolves([]) }, { getOptionalBoolean: sandbox.stub().returns(true) },
      );
      const choose = sandbox.stub().resolves({ ...pose, style: 'keep', sequence: 'single' });
      const { api, run, getConversation, getMessage, trigger } = fixture(true, new CompanionDirector({ choose }, personality));
      run.projectId = projectId;
      run.status = 'completed';
      getConversation.callsFake(async () => room());
      getMessage.callsFake(async () => {
        if (moveAt === 'trigger') projectId = 'other-project';
        return trigger;
      });
      if (moveAt === 'never') {
        await request(api).post(route).send(optIn).expect(200);
        sinon.assert.calledOnce(choose);
        assert.deepEqual(JSON.parse(choose.firstCall.args[0]).personality.preferences, ['Gentle encouragement.']);
        assert(!choose.firstCall.args[0].includes(projectId));
      } else {
        await request(api).post(route).send(optIn).expect(409, { error: 'This Run has no eligible chat message.' });
        sinon.assert.notCalled(choose);
        sinon.assert.callCount(explicitPreferences, moveAt === 'trigger' ? 0 : 1);
      }
    });
  }

  it('withholds personalized Run text when its scope cannot be verified', async () => {
    const choose = sandbox.stub();
    const read = sandbox.stub().rejects(new Error('private scope details'));
    const { api } = fixture(true, new CompanionDirector({ choose }, { read }));
    await request(api).post(route).send(optIn).expect(503, { error: 'Run companion unavailable.' });
    sinon.assert.calledOnceWithExactly(read, 'owner', 'room', { projectId: null, fresh: false });
    sinon.assert.notCalled(choose);
  });

  it('posts the activity only and does not read the trigger or personalize', async () => {
    const { api, getMessage, director } = fixture();
    assert(validInput(activity));
    const response = await request(api).post(route).send(activity).expect(200).expect('Cache-Control', 'no-store');
    sinon.assert.notCalled(getMessage);
    assert.deepEqual(response.body, pose);
    assert(validOutput(response.body));
    assert(!validOutput({ ...pose, face: 'Unknown' }));
    const [data, signal, owner, room] = director.decide.firstCall.args;
    assert.deepEqual(JSON.parse(JSON.stringify(data)), { surface: 'chat', ...activity, lines: [] });
    assert(signal instanceof AbortSignal);
    assert.equal(owner, 'owner');
    assert.equal(room, 'room');
  });

  it('limits explicit dialogue to triggering text with no media or history', async () => {
    const { api, trigger, getMessage, director } = fixture();
    trigger.content.unshift({ type: 'text', text: 'x'.repeat(540) });
    assert(validInput(optIn));
    await request(api).post(route).send(optIn).expect(200);
    sinon.assert.calledOnceWithExactly(getMessage, 'start');
    const data = director.decide.firstCall.args[0];
    assert.equal(data.personalize, true);
    assert.deepEqual(data.lines, [{ speaker: 'user', text: 'x'.repeat(470) + '\nI did it!' }]);
  });

  it('skips cross-room, noninteractive, private, voice and empty triggers', async () => {
    const { api, run, trigger, director } = fixture();
    const check = () => request(api).post(route).send(optIn).expect(409);
    run.origin = 'schedule';
    await check();
    run.origin = 'interactive';
    trigger.conversationId = 'other';
    await check();
    trigger.conversationId = 'room';
    trigger.voice = { kind: 'spoken', sessionId: 'session' };
    await check();
    delete trigger.voice;
    trigger.content = [{ type: 'text', text: 'Bearer ' + 'x'.repeat(20) }];
    await check();
    trigger.content = [];
    await check();
    sinon.assert.notCalled(director.decide);
  });

  it('rejects premature success and stale activities, and validates model output', async () => {
    const { api, run, director } = fixture();
    await request(api).post(route).send({ activity: 'completed' }).expect(409);
    run.status = 'failed';
    await request(api).post(route).send({ activity: 'completed' }).expect(409);
    await request(api).post(route).send(activity).expect(409);
    sinon.assert.notCalled(director.decide);
    director.decide.resolves({ gesture: 'rest', mood: 'steady', face: 'Soft' });
    await request(api).post(route).send({ activity: 'failed' }).expect(503);
    sinon.assert.calledOnce(director.decide);
  });

  it('shares the decision budget with active calls without affecting the Run', async () => {
    const { api, decisions, director } = fixture();
    const find = sandbox.stub().resolves({ sessionId: 'call', userId: 'owner', status: 'active', leaseExpiresAt: Date.now() + 60000 });
    const voice = new VoiceCompanionService({ find }, decisions);
    sandbox.stub(Date, 'now').returns(10000);
    await voice.decide('call', 'owner', { activity: 'working', lines: [] }, new AbortController().signal);
    await request(api).post(route).send(activity).expect(429);
    sinon.assert.calledOnce(director.decide);
  });
});
