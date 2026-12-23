import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { createDocument } from 'zod-openapi';
import { VoiceSessionAppService } from '../../../../src/core/application/services/voice/session/VoiceSessionAppService.js';
import { VoiceSessionRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/live/VoiceSessionRouter.js';
import { voiceSessionHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/live/openapi/VoiceSessionRouter.openapi.js';
import { AppError } from '../../../../src/shared/types/errorTypes.js';
import { VoiceRequestConflictError } from '../../../../src/core/domain/errors/VoiceRequestConflictError.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

describe('Voice HTTP request contracts preserve existing admission boundaries', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture(authenticated = true) {
    const service = sandbox.createStubInstance(VoiceSessionAppService);
    service.answerTaskClarification.resolves();
    service.requestCommand.resolves({ status: 'accepted', request: { id: 'request', revision: 2, state: 'collecting', summary: 'A request' } });
    service.list.resolves({ sessions: [] });
    const api = express().use(express.json(), (req, _res, next) => {
      if (authenticated) Object.assign(req, { userId: 'owner' });
      next();
    }, new VoiceSessionRouter(unused(), service, unused(), unused()).router);
    return { service, api };
  }

  it('documents UTF-16 limits separately from JSON Schema code-point upper bounds', () => {
    const document = createDocument({ openapi: '3.1.1', info: { title: 'Voice requests', version: 'test' }, paths: voiceSessionHttpContract.paths });
    for (const [path, fields] of [
      ['/sessions/{sessionId}/tasks/{taskId}/clarifications', { holdId: 128, commandId: 128, text: 6000 }],
      ['/sessions/{sessionId}/requests/{requestId}/clarifications', { commandId: 128, questionId: 128, text: 6000 }],
      ['/sessions/{sessionId}/requests/{requestId}/cancel', { commandId: 128 }],
    ] as const) {
      const body = document.paths![path]!.post!.requestBody;
      assert(body && 'content' in body);
      const media = body.content['application/json'];
      assert(media && !('$ref' in media));
      const schema = media.schema as { properties: Record<string, { maxLength?: number; description?: string }> };
      for (const [name, maximum] of Object.entries(fields)) {
        assert.equal(schema.properties[name].maxLength, maximum);
        assert.match(schema.properties[name].description ?? '', new RegExp(`${maximum} UTF-16 code units`));
        assert.match(schema.properties[name].description ?? '', /JSON Schema.*code points/);
      }
    }
    for (const parameter of document.paths!['/sessions']!.get!.parameters ?? []) {
      assert('schema' in parameter && typeof parameter.schema === 'object' && !('$ref' in parameter.schema));
      if (parameter.name === 'pendingOnly') {
        assert.deepEqual(parameter.schema.enum, ['true', 'false']);
        assert.match(parameter.description ?? '', /unresolved questions/);
      } else {
        assert.match(parameter.schema.description ?? '', /128 UTF-16 code units/);
      }
    }
  });

  for (const scope of ['task', 'request'] as const) {
    it(`preserves untrimmed text and exact BMP/supplementary limits for ${scope} clarification`, async () => {
      const { service, api } = fixture();
      const url = scope === 'task' ? '/sessions/session/tasks/task/clarifications' : '/sessions/session/requests/request/clarifications';
      const identity = scope === 'task' ? { holdId: 'hold', commandId: 'command' } : { questionId: 'question', commandId: 'command', expectedRevision: 1 };
      const method = scope === 'task' ? service.answerTaskClarification : service.requestCommand;
      for (const text of ['', ' \t\n\ufeff', '  answer  ', 'x'.repeat(6000), 'x'.repeat(6001),
        '😀'.repeat(3000), '😀'.repeat(3001), `x${'😀'.repeat(2999)}y`, `x${'😀'.repeat(3000)}`]) {
        method.resetHistory();
        const response = await request(api).post(url).send({ ...identity, text, ignored: true });
        const accepted = text.trim().length > 0 && text.length <= 6000;
        assert.equal(response.status, accepted ? 202 : 422, `units=${text.length}`);
        if (accepted) {
          const command = scope === 'task' ? { ...identity, text } : { kind: 'clarification', ...identity, text };
          assert.equal(method.callCount, 1);
          assert.deepEqual(method.firstCall.args, ['session', 'owner', scope, command]);
        } else {
          sinon.assert.notCalled(method);
          assert.match(response.body.error, scope === 'task' ? /answer up to 6000 characters/ : /current request revision/);
        }
      }
    });
  }

  it('preserves identifier, revision and ignored-field handling for cancellation and clarification', async () => {
    const { service, api } = fixture();
    for (const [commandId, accepted] of [['x'.repeat(128), true], ['x'.repeat(129), false], ['😀'.repeat(64), true], ['😀'.repeat(65), false], [' ', true], ['', false]] as const) {
      service.requestCommand.resetHistory();
      const response = await request(api).post('/sessions/session/requests/request/cancel')
        .send({ commandId, expectedRevision: 1, questionId: null, text: 42 });
      assert.equal(response.status, accepted ? 202 : 422);
      if (accepted) sinon.assert.calledOnceWithExactly(service.requestCommand, 'session', 'owner', 'request', { kind: 'cancel', commandId, expectedRevision: 1 });
      else sinon.assert.notCalled(service.requestCommand);
    }
    for (const expectedRevision of [0, -1, 1.5, '1', null, 1, 1e20]) {
      service.requestCommand.resetHistory();
      const response = await request(api).post('/sessions/session/requests/request/cancel').send({ commandId: 'command', expectedRevision });
      const accepted = typeof expectedRevision === 'number' && Number.isInteger(expectedRevision) && expectedRevision >= 1;
      assert.equal(response.status, accepted ? 202 : 422);
      if (!accepted) sinon.assert.notCalled(service.requestCommand);
    }
    for (const [url, identity, field] of [
      ['/sessions/session/tasks/task/clarifications', { holdId: 'hold', commandId: 'command' }, 'holdId'],
      ['/sessions/session/requests/request/clarifications', { questionId: 'question', commandId: 'command', expectedRevision: 1 }, 'questionId'],
    ] as const) {
      for (const value of ['😀'.repeat(64), '😀'.repeat(65)]) {
        const response = await request(api).post(url).send({ ...identity, [field]: value, text: 'answer' });
        assert.equal(response.status, value.length <= 128 ? 202 : 422);
      }
    }
  });

  it('keeps query identifiers, cursor omission and Cache-Control unchanged', async () => {
    const { service, api } = fixture();
    for (const [conversationId, before, accepted] of [
      ['conversation', undefined, true], ['😀'.repeat(64), 'cursor', true], ['😀'.repeat(65), undefined, false],
      ['conversation', '😀'.repeat(64), true], ['conversation', '😀'.repeat(65), false], ['', undefined, false],
      ['conversation', '', false], [' ', undefined, true],
    ] as const) {
      service.list.resetHistory();
      const query = { conversationId, ...(before === undefined ? {} : { before }), ignored: 'value' };
      const response = await request(api).get('/sessions').query(query);
      assert.equal(response.status, accepted ? 200 : 422);
      if (accepted) {
        assert.equal(response.headers['cache-control'], 'no-store');
        sinon.assert.calledOnceWithExactly(service.list, conversationId, 'owner', before, false);
      } else sinon.assert.notCalled(service.list);
    }
  });

  it('selects unresolved calls only on an explicit request', async () => {
    const { service, api } = fixture();
    for (const pendingOnly of ['true', 'false', 'invalid']) {
      service.list.resetHistory();
      const response = await request(api).get('/sessions').query({ conversationId: 'conversation', pendingOnly });
      if (pendingOnly === 'invalid') {
        assert.equal(response.status, 422);
        sinon.assert.notCalled(service.list);
      } else {
        assert.equal(response.status, 200);
        sinon.assert.calledOnceWithExactly(service.list, 'conversation', 'owner', undefined, pendingOnly === 'true');
      }
    }
  });

  it('rejects missing authentication and malformed bodies before invoking application services', async () => {
    for (const authenticated of [false, true]) {
      const { service, api } = fixture(authenticated);
      for (const url of ['/sessions/session/tasks/task/clarifications', '/sessions/session/requests/request/clarifications', '/sessions/session/requests/request/cancel']) {
        for (const body of [null, [], {}, { commandId: 123, expectedRevision: 1 }]) {
          await request(api).post(url).send(body ?? undefined).expect(authenticated ? 422 : 401);
        }
      }
      sinon.assert.notCalled(service.answerTaskClarification);
      sinon.assert.notCalled(service.requestCommand);
    }
  });

  it('preserves application authorization failures and stale-request conflict details', async () => {
    const { service, api } = fixture();
    service.answerTaskClarification.rejects(new AppError(403, 'Not allowed.'));
    const denied = await request(api).post('/sessions/session/tasks/task/clarifications')
      .send({ holdId: 'hold', commandId: 'command', text: 'answer' }).expect(403);
    assert.deepEqual(denied.body, { error: 'Not allowed.' });
    const current = { id: 'request', revision: 2, state: 'collecting' as const, summary: 'Updated request' };
    service.requestCommand.rejects(new VoiceRequestConflictError(current));
    const stale = await request(api).post('/sessions/session/requests/request/cancel')
      .send({ commandId: 'command', expectedRevision: 1 }).expect(409);
    assert.deepEqual(stale.body, { error: 'This request changed. Review its current question and state.',
      code: 'voice_request_stale', current, details: { current } });
  });
});
