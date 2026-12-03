import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { VoiceSessionAppService } from '../../../../src/core/application/services/voice/session/VoiceSessionAppService.js';
import { VoiceDelegationCoordinator } from '../../../../src/core/application/services/voice/tasks/VoiceDelegationCoordinator.js';
import type { VoiceSessionRecord } from '../../../../src/core/domain/models/voice/VoiceSession.js';
import { VoiceSessionRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/live/VoiceSessionRouter.js';
import { voiceSessionHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/live/openapi/VoiceSessionRouter.openapi.js';
import { KnexVoiceSessionRepository } from '../../../../src/core/infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { DefaultToolInvocationService } from '../../../../src/core/infrastructure/services/tools/DefaultToolInvocationService.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}

describe('Voice session recovery HTTP contract', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(createDocument({ openapi: '3.1.1', info: { title: 'Voice sessions', version: 'test' },
    paths: voiceSessionHttpContract.paths }), 'https://gaia.example/voice-session-contract');
  const validate = ajv.getSchema('https://gaia.example/voice-session-contract#/paths/~1sessions~1{sessionId}/get/responses/200/content/application~1json/schema');

  for (const supportsSubagents of [true, false, undefined]) {
    it(`serializes the actual recovered session with child-review capability ${String(supportsSubagents)}`, async () => {
      const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
      const session: VoiceSessionRecord = {
        sessionId: 'voice-session', conversationId: 'conversation', userId: 'owner', ownerId: 'internal-lease-owner',
        modelId: 'synthetic/live', voice: 'synthetic', status: 'disconnected', recordingStatus: 'off',
        epoch: 1, generation: 1, contextRevision: 1, startedAt: 1792756800000, updatedAt: 1792756800000,
        leaseExpiresAt: 1792756830000, usageComplete: false, ...(supportsSubagents === undefined ? {} : { supportsSubagents }),
      };
      repository.find.withArgs(session.sessionId, 'owner').resolves(session);
      const caption = {
        id: 'entry', messageId: 'spoken', sessionId: session.sessionId, epoch: 1, speaker: 'assistant' as const,
        index: 0, revision: 2, text: 'One taco.', startMs: 2400, endMs: 3100, partial: false,
      };
      const entries = [{ ...caption, messageSequence: 4 }, { ...caption, id: 'pending', messageId: 'pending-message', index: 1 }];
      repository.entries.withArgs(session.sessionId, 'owner', { includeMessageSequence: true }).resolves(entries);
      repository.recordings.resolves([]);
      repository.delegations.resolves([]);
      const delegations = sandbox.createStubInstance(VoiceDelegationCoordinator);
      delegations.readTasks.resolves([{ taskId: 'task', runId: 'authorized-run', status: 'completed', contextRevision: 1 }]);
      const receipts = [{ resourceId: 'Cart', revision: 2, confirmation: 'One taco.' }];
      const invocations = sandbox.createStubInstance(DefaultToolInvocationService);
      invocations.recoverVoiceReceipts.withArgs('conversation', ['authorized-run']).resolves(receipts);
      const service = new VoiceSessionAppService(unused(), unused(), unused(), unused(), repository,
        unused(), unused(), delegations, unused(), unused(), unused(), undefined, undefined, invocations);
      const api = express().use((req, _res, next) => { Object.assign(req, { userId: 'owner' }); next(); },
        new VoiceSessionRouter(unused(), service, unused()).router);

      const response = await request(api).get('/sessions/voice-session').expect(200);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(response.body.entries, entries);
      assert.deepEqual(response.body.receipts, receipts);
      assert.equal(response.body.session.supportsSubagents, supportsSubagents);
      assert.equal(Object.hasOwn(response.body.session, 'supportsSubagents'), supportsSubagents !== undefined);
      assert.equal(Object.hasOwn(response.body.session, 'ownerId'), false);
      assert.equal(Object.hasOwn(response.body.session, 'userId'), false);
      assert(validate);
      assert.equal(validate(response.body), true, JSON.stringify(validate.errors));

      await request(api).get('/sessions/another-owners-session').expect(404);
      sinon.assert.calledOnce(invocations.recoverVoiceReceipts);
    });
  }
});
