import assert from 'node:assert/strict';
import {
  validateVideoOptions,
  type ResolvedVideoReference,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { wanModelCatalog, wanVideoRequest } from './WanVideoRequest.js';

const image = (
  i: number,
  role: ResolvedVideoReference['role'] = 'reference',
): ResolvedVideoReference => ({
  mediaId: 'i' + i,
  role,
  mimeType: 'image/png',
  bytes: Buffer.from('png'),
});
const clip = (i: number, kind: 'audio' | 'video', duration = 2): ResolvedVideoReference => ({
  mediaId: kind + i,
  role: 'reference',
  mimeType: kind === 'video' ? 'video/mp4' : 'audio/mpeg',
  duration,
  deliveryUrl: 'https://media.example/clip',
});
const wan = 'alibaba/wan3.0-video';
const happy = 'alibaba/happywan';
const prompt = 'A blue boat.';

describe('Wan video requests', () => {
  it('accepts the longest text-only clip for each model and rejects one second over', () => {
    for (const { id, capabilities } of wanModelCatalog()) {
      const maximum = id.startsWith('alibaba/happywan') ? 45 : 30;
      assert.equal(capabilities.maxDuration, maximum);
      assert.equal(wanVideoRequest({ prompt, duration: maximum }, id).parameters.duration, maximum);
      assert.throws(() => wanVideoRequest({ prompt, duration: maximum + 1 }, id));
    }
  });
  it('advertises exactly the four models and preserves each family’s native fields', () => {
    assert.equal(wanModelCatalog().length, 4);
    for (const { id, providerModel } of wanModelCatalog()) {
      const body = wanVideoRequest({ prompt, resolution: '480p', duration: 2, audio: false }, id);
      assert.equal(body.model, providerModel);
      assert.equal(body.parameters.resolution, '480P');
      assert.equal(body.parameters.audio, false);
      assert.equal(
        'reference_task_type' in body.parameters ? body.parameters.reference_task_type : undefined,
        id.includes('happywan') ? 'auto' : undefined,
      );
    }
  });
  it('accepts end frame alone only for HappyWan and rejects mixed modes', () => {
    assert.equal(
      wanVideoRequest({ prompt, references: [image(1, 'lastFrame')] }, happy).input.media?.[0].type,
      'last_frame',
    );
    for (const model of [wan, 'google/gemini-omni-1.1-flash', 'minimax/MiniMax-H3']) {
      assert.throws(() => validateVideoOptions(model, { references: [image(1, 'lastFrame')] }));
    }
    assert.throws(() =>
      wanVideoRequest({ prompt, references: [image(1, 'firstFrame'), image(2)] }, happy),
    );
  });
  it('accepts the documented mixed-media boundary and rejects each kind’s overflow', () => {
    const images = Array.from({ length: 50 }, (_, i) => image(i));
    const videos = Array.from({ length: 10 }, (_, i) => clip(i, 'video'));
    const audio = Array.from({ length: 10 }, (_, i) => clip(i, 'audio'));
    const refs = [...images, ...videos, ...audio];
    assert.equal(wanVideoRequest({ prompt, references: refs }, happy).input.media?.length, 70);
    for (const over of [
      [...refs, image(50)],
      [...images, image(50)],
      [...videos, clip(10, 'video')],
      [...audio, clip(10, 'audio')],
    ]) {
      assert.throws(() => wanVideoRequest({ prompt, references: over }, happy));
    }
    assert.throws(() =>
      wanVideoRequest({ prompt, references: [clip(1, 'video', 12), clip(2, 'video', 5)] }, wan),
    );
    assert.throws(() =>
      wanVideoRequest({ prompt, duration: 29, references: [clip(1, 'video')] }, wan),
    );
  });
  it('preserves mixed reference order and uses only native Wan 3.0 parameters for edits', () => {
    const refs = [clip(1, 'audio'), image(1), clip(1, 'video'), image(2)];
    const body = wanVideoRequest({ prompt, operation: 'edit', references: refs }, wan);
    assert.deepEqual(
      body.input.media?.map((item) => item.type),
      ['reference_audio', 'reference_image', 'reference_video', 'reference_image'],
    );
    assert.equal(body.input.prompt, 'Edit Video 1. ' + prompt);
    assert.ok(!('reference_task_type' in body.parameters));
  });
  it('uses the explicit HappyWan editing rules and requires source video', () => {
    const result = wanVideoRequest(
      { prompt, operation: 'edit', references: [clip(1, 'video'), image(1)] },
      happy,
    );
    assert.ok('reference_task_type' in result.parameters);
    assert.equal(result.parameters.reference_task_type, 'edit');
    assert.equal(result.parameters.duration, -1);
    assert.equal(result.parameters.ratio, 'adaptive');
    assert.throws(() =>
      wanVideoRequest(
        { prompt, operation: 'extend', references: [clip(1, 'video'), image(1)] },
        happy,
      ),
    );
    assert.throws(() =>
      wanVideoRequest({ prompt, operation: 'edit', references: [image(1)] }, happy),
    );
  });
  it('preserves existing option and reference limits for other providers', () => {
    for (const model of [
      'azure/sora-2',
      'togetherai/ByteDance/Seedance-1.0-lite',
      'alibaba/happyhorse-1.1-t2v',
      'google/gemini-omni-1.1-flash',
      'minimax/MiniMax-H3',
    ]) {
      validateVideoOptions(model, {});
      for (const unsupported of [
        { resolution: '480p' as const },
        { audio: false },
        { duration: 2 },
        { references: Array.from({ length: 5 }, (_, i) => image(i)) },
      ]) {
        assert.throws(() => validateVideoOptions(model, unsupported));
      }
    }
  });
});
