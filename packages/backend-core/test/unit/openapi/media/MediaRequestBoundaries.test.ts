import 'reflect-metadata';
import assert from 'node:assert/strict';
import express from 'express';
import type { Request } from 'express';
import request from 'supertest';
import sinon from 'sinon';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats, { type FormatsPlugin } from 'ajv-formats';
import { createDocument } from 'zod-openapi';
import { VoiceSessionRouter } from '../../../../src/core/infrastructure/api/v1/routers/media/live/VoiceSessionRouter.js';
import { VoiceSessionAppService } from '../../../../src/core/application/services/voice/session/VoiceSessionAppService.js';
import { voiceSessionHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/live/openapi/VoiceSessionRouter.openapi.js';
import { startRealtimeBootstrapFixture } from '../../../integration/realtime/support/RealtimeBootstrapFixture.js';
import { realtimeHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/live/openapi/RealtimeRouter.openapi.js';
import type { HttpApiContract } from '../../../../src/shared/http/openapi/HttpApiContract.js';

import { videosHttpContract } from '../../../../src/core/infrastructure/api/v1/routers/media/videos/VideosRouter.openapi.js';
import { VideoGenerationRequestSchema } from '../../../../src/core/infrastructure/api/v1/requests/videos/VideoGenerationRequestSchema.js';
import { OMNI_VIDEO_MODEL, validateVideoOptions } from '../../../../src/core/domain/models/videos/VideoGenerationRequest.js';

function unused<T>(): T {
  return new Proxy({}, { get: (_target, name) => { throw new Error(`Unexpected port access: ${String(name)}`); } }) as T;
}
function requestValidator(contract: HttpApiContract, path: string, mime = 'application/json') {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  (addFormats as unknown as FormatsPlugin)(ajv);
  ajv.addSchema(createDocument({ openapi: '3.1.1', info: { title: 'Media boundaries', version: 'test' }, paths: contract.paths }), 'https://gaia.example/media-boundaries');
  const escaped = path.replaceAll('~', '~0').replaceAll('/', '~1');
  const validate = ajv.getSchema(`https://gaia.example/media-boundaries#/paths/${escaped}/post/requestBody/content/${mime.replaceAll('/', '~1')}/schema`);
  assert(validate);
  return validate;
}

describe('Media request contracts preserve HTTP boundary checks', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  for (const fixture of [
    { path: '/sessions/{sessionId}/tasks/{taskId}/clarifications', url: '/sessions/session-1/tasks/task-1/clarifications', base: { holdId: 'hold-1', commandId: 'command-1' } },
    { path: '/sessions/{sessionId}/requests/{requestId}/clarifications', url: '/sessions/session-1/requests/request-1/clarifications', base: { commandId: 'command-1', expectedRevision: 1, questionId: 'question-1' } },
  ]) {
    it(`rejects blank answers and preserves padded answers for ${fixture.path}`, async () => {
      const service = sandbox.createStubInstance(VoiceSessionAppService);
      service.answerTaskClarification.resolves();
      service.requestCommand.resolves({ status: 'accepted', request: { id: 'request-1', revision: 2, state: 'collecting', summary: 'A request' } });
      const router = new VoiceSessionRouter(unused(), service, unused(), unused());
      const api = express().use(express.json(), (req, _res, next) => { (req as Request & { userId: string }).userId = 'owner'; next(); }, router.router);
      const validate = requestValidator(voiceSessionHttpContract, fixture.path);
      for (const text of ['', ' ', '\t\n', '\u00a0', '  answer  ', 'line one\nline two']) {
        const body = { ...fixture.base, text };
        const accepted = text.trim().length > 0;
        const response = await request(api).post(fixture.url).send(body);
        assert.equal(response.status, accepted ? 202 : 422, JSON.stringify(text));
        assert.equal(validate(body), accepted, `${fixture.path}: ${JSON.stringify(text)}`);
      }
    });
  }

  it('rejects whitespace-only SDP in both raw and JSON offers before contacting a provider', async () => {
    const fixture = await startRealtimeBootstrapFixture();
    try {
      for (const mime of ['application/sdp', 'application/json']) {
        const validate = requestValidator(realtimeHttpContract, '/', mime);
        for (const offer of [' ', '\t\n', '\u00a0']) {
          const body = mime === 'application/json' ? { offer } : offer;
          const response = await request(fixture.app).post('/api/v1/realtime')
            .auth(fixture.token, { type: 'bearer' }).set('Content-Type', mime).send(body).expect(400);
          assert.equal(response.body.error, 'WebRTC offer must be a non-empty SDP string.');
          assert.equal(validate(body), false, `${mime}: ${JSON.stringify(offer)}`);
        }
      }
      sinon.assert.notCalled(fixture.provider.handleWebRtcOffer);
    } finally {
      await fixture.close();
    }
  });

  it('matches Vidu duration limits in the runtime and the published contract', () => {
    const validate = requestValidator(videosHttpContract, '/');

    for (const [model, minimum] of [
      ['vidu/viduq3-pro', 1], ['vidu/viduq3-turbo', 1], ['vidu/viduq4-preview', 3],
    ] as const) {
      for (const duration of [minimum - 1, minimum, 5, 15.5, 16, 17, null, '8']) {
        const body = { prompt: 'Animate a sailboat.', model, duration, references: [{ mediaId: 'boat', role: 'firstFrame' }] };
        const valid = typeof duration === 'number' && Number.isInteger(duration) && duration >= minimum && duration <= 16;
        const parsed = VideoGenerationRequestSchema.safeParse(body);

        assert.equal(validate(body), valid);
        if (valid) assert(parsed.success);
        if (parsed.success) {
          if (valid) assert.doesNotThrow(() => validateVideoOptions(model, parsed.data));
          else assert.throws(() => validateVideoOptions(model, parsed.data));
        }
      }
    }

    for (const model of [OMNI_VIDEO_MODEL, 'minimax/MiniMax-H3', 'azure/sora-2']) {
      const body = { prompt: 'A boat', model, duration: 5 };
      assert.equal(validate(body), false);
      assert.throws(() => validateVideoOptions(model, body));
    }

    for (const references of [undefined, []]) {
      for (let duration = 1; duration <= 16; duration++) {
        const model = 'vidu/viduq4-preview';
        const body = { prompt: 'A boat', model, duration, references };
        const accepted = [5, 10, 15].includes(duration);
        assert.equal(validate(body), accepted);
        if (accepted) assert.doesNotThrow(() => validateVideoOptions(model, body));
        else assert.throws(() => validateVideoOptions(model, body));
      }
    }

    const withDefault = { prompt: 'A boat', duration: 16 };
    assert(validate(withDefault));
    assert.doesNotThrow(() => validateVideoOptions('vidu/viduq3-pro', withDefault));
    assert.throws(() => validateVideoOptions(OMNI_VIDEO_MODEL, withDefault));
  });

  it('keeps Q4 guidance and positional frames distinct in the runtime and OpenAPI contract', () => {
    const validate = requestValidator(videosHttpContract, '/');
    const model = 'vidu/viduq4-preview';
    const first = { mediaId: 'opening', role: 'firstFrame' } as const;
    const last = { mediaId: 'closing', role: 'lastFrame' } as const;
    const guidance = Array.from({ length: 5 }, (_, i) => ({ mediaId: String(i), role: 'reference' as const }));

    for (const [references, accepted] of [
      [[last, first], true], [guidance.slice(0, 4), true], [guidance, false],
      [[last], false], [[first, guidance[0]], false], [[first, { ...first, mediaId: 'another' }], false],
    ] as const) {
      const body = { prompt: 'A sailboat at sunset.', model, references: [...references] };
      assert.equal(validate(body), accepted, JSON.stringify(body.references));

      const parsed = VideoGenerationRequestSchema.safeParse(body);
      if (accepted) assert(parsed.success);
      if (parsed.success) {
        if (accepted) assert.doesNotThrow(() => validateVideoOptions(model, parsed.data));
        else assert.throws(() => validateVideoOptions(model, parsed.data));
      }
    }
  });

  it('describes H3 frame, aspect ratio and resolution constraints', () => {
    const validate = requestValidator(videosHttpContract, '/');
    const first = { mediaId: 'frame', role: 'firstFrame' } as const;
    const reference = { mediaId: 'style', role: 'reference' } as const;
    const model = 'minimax/MiniMax-H3-Highspeed';

    for (const [options, accepted] of [
      [{ aspectRatio: '9:16' }, true],
      [{ references: [first] }, true],
      [{ references: [reference], aspectRatio: '16:9' }, true],
      [{ resolution: '720p' }, false],
      [{ references: [first], aspectRatio: '16:9' }, false],
      [{ references: [first, reference] }, false],
    ] as const) {
      const body = { prompt: 'Animate a landscape.', model, ...options };
      const parsed = VideoGenerationRequestSchema.parse(body);

      assert.equal(validate(body), accepted);
      if (accepted) assert.doesNotThrow(() => validateVideoOptions(model, parsed));
      else assert.throws(() => validateVideoOptions(model, parsed));
    }
  });

  it('describes normalized video text and the real reference ordering and uniqueness policy', () => {
    const validate = requestValidator(videosHttpContract, '/');
    for (const sample of [
      { prompt: 'A forest' }, { prompt: ' \t\n' }, { prompt: ` ${'x'.repeat(32_000)} ` },
      { prompt: 'A forest', references: [{ mediaId: 'source', role: 'lastFrame' }] },
      { prompt: 'A forest', references: [{ mediaId: 'source', role: 'firstFrame' }, { mediaId: 'other', role: 'lastFrame' }] },
      { prompt: 'A forest', references: [{ mediaId: 'source', role: 'firstFrame' }, { mediaId: 'other', role: 'firstFrame' }] },
      { prompt: 'A forest', references: [{ mediaId: 'source', role: 'reference' }, { mediaId: 'source', role: 'reference' }] },
      { prompt: 'A forest', references: [{ mediaId: ` ${'x'.repeat(200)} `, role: 'reference' }] },
    ]) {
      const body = { model: OMNI_VIDEO_MODEL, ...sample };
      const parsed = VideoGenerationRequestSchema.safeParse(body);
      let accepted = parsed.success;
      if (parsed.success) {
        try { validateVideoOptions(OMNI_VIDEO_MODEL, parsed.data); } catch { accepted = false; }
      }
      assert.equal(validate(body), accepted, JSON.stringify(body));
    }
  });

  it('provides a video example whose options work independently of the default model', () => {
    const body = videosHttpContract.paths['/']?.post?.requestBody;
    assert(body && 'content' in body);
    const sample = body.content['application/json']?.example;
    const parsed = VideoGenerationRequestSchema.parse(sample);
    assert(requestValidator(videosHttpContract, '/')(sample));
    for (const defaultModel of ['openai/sora', OMNI_VIDEO_MODEL]) {
      assert.doesNotThrow(() => validateVideoOptions(parsed.model ?? defaultModel, parsed));
    }
  });
});
