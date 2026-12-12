import { strict as assert } from 'node:assert';
import OpenAI from 'openai';
import type { ResponseInput, ResponseVideoMetadataCall } from 'openai/resources/responses/responses.js';
import sinon from 'sinon';
import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import { OpenAIResponsesContextAdapter } from '../../../context/OpenAIResponsesContextAdapter.js';
import { OpenAIConversationMedia, withConversationMedia } from './OpenAIConversationMedia.js';
import { decodeOpenAIResponsesCheckpointItems } from './OpenAIResponsesCheckpointCodec.js';
import { OpenAIVideoReader } from './OpenAIVideoReader.js';

const model = 'gpt-6.3-astra';
const audio = 'data:audio/wav;base64,ZmFrZQ==';
const input: ResponseInput = [{
  role: 'user',
  content: [
    { type: 'input_video_reference', execution: 'client', video_id: 'original' },
    { type: 'input_audio', audio_url: audio },
  ],
}];
const metadata: ResponseVideoMetadataCall = {
  type: 'video_metadata_call', execution: 'client', id: 'meta', call_id: 'request', video_id: 'original',
};

describe('Astra conversation media', () => {
  afterEach(() => sinon.restore());

  it('offers client reads alongside functions only for video turns', () => {
    const params = { model, input, tools: [{ type: 'function' as const, name: 'check', parameters: null, strict: false }] };
    const request = withConversationMedia(params);

    assert.deepEqual(request.tools, [...params.tools, { type: 'video_read', execution: 'client' }]);
    assert.equal(params.tools.length, 1);
    assert.equal(withConversationMedia({ model, input: [] }).input.length, 0);
    assert.equal(withConversationMedia({ ...params, model: 'gpt-6.2-astra' }).tools.length, 1);
    assert.throws(() => withConversationMedia({ model, input: [{
      role: 'user', content: [{ type: 'input_audio', audio_url: 'https://invalid.example/a.wav' }],
    }] }), /inline audio/);
  });

  it('bounds inline data including the audio prefix and replayed frames', () => {
    const inline = 'data:audio/wav;base64,' + 'a'.repeat(50 * 1024 * 1024);
    assert.throws(() => withConversationMedia({ model, input: [{
      role: 'user', content: [{ type: 'input_audio', audio_url: inline }],
    }] }), { code: 'media_input_too_large' });

    const frame = { timestamp_seconds: 0, image_url: 'data:image/jpeg;base64,' + 'a'.repeat(1024 * 1024) };
    assert.throws(() => withConversationMedia({ model, input: [...input, {
      type: 'video_read_call_output', execution: 'client', status: 'completed', call_id: 'read',
      output: { frames: Array.from({ length: 512 }, () => frame) },
    }] }), { code: 'media_input_too_large' });
  });

  it('refuses unreferenced IDs and cancellation before accessing media', async () => {
    const resolve = sinon.stub();
    const media = new OpenAIConversationMedia('owner', { resolveContentMedia: resolve } as unknown as ContentMediaService);

    await assert.rejects(media.fulfill([{ ...metadata, video_id: 'other' }], input), /Unknown video/);
    await assert.rejects(media.fulfill([metadata], []), /Unknown video/);
    await assert.rejects(media.fulfill([metadata], input, AbortSignal.abort()), { name: 'AbortError' });
    sinon.assert.notCalled(resolve);
  });

  it('reauthorizes an approval reference and answers metadata and read calls in order', async () => {
    const resolve = sinon.stub().resolves([{ type: 'video', mediaId: 'original', url: 'data:video/mp4;base64,YQ==' }]);
    const media = new OpenAIConversationMedia('owner', { resolveContentMedia: resolve } as unknown as ContentMediaService);
    const info = { duration_seconds: 4, width: 10, height: 10, source_fps: 10, has_audio: true };
    const section = { audio: { start_seconds: 0, audio_url: audio } };
    sinon.stub(OpenAIVideoReader.prototype, 'metadata').resolves(info);
    sinon.stub(OpenAIVideoReader.prototype, 'read').resolves(section);

    const result = await media.fulfill([metadata, {
      type: 'video_read_call', status: 'completed', execution: 'client', video_id: 'original',
      call_id: 'interval', id: 'read', start_seconds: 0, end_seconds: 1, modalities: ['audio'],
    }], input);

    sinon.assert.calledOnceWithExactly(resolve, [{ type: 'video', mediaId: 'original' }], 'model_input', 'owner');
    assert.deepEqual(result, [
      { type: 'video_metadata_call_output', execution: 'client', call_id: 'request', output: info },
      { type: 'video_read_call_output', execution: 'client', status: 'completed', call_id: 'interval', output: section },
    ]);
    assert.deepEqual(decodeOpenAIResponsesCheckpointItems(JSON.parse(JSON.stringify(result))), result);
    assert.throws(() => decodeOpenAIResponsesCheckpointItems([{ ...metadata, execution: 'server', file_id: 'remote' }]));
  });

  it('counts returned images and sound without sending video items to the count endpoint', async () => {
    const bodies: string[] = [];
    const client = new OpenAI({
      apiKey: 'test',
      fetch: async (_url, init) => {
        bodies.push(String(init?.body));
        return Response.json({ object: 'response.input_tokens', input_tokens: 200 });
      },
    });
    const context = new OpenAIResponsesContextAdapter(client, model, 1_050_000, 128_000);
    const history: ResponseInput = [...input, {
      type: 'video_read_call_output', execution: 'client', status: 'completed', call_id: 'interval',
      output: {
        frames: [{ timestamp_seconds: 0, image_url: 'data:image/jpeg;base64,YQ==' }],
        audio: { start_seconds: 0, audio_url: audio },
      },
    }];

    assert.ok(await context.countTokens(history) > 200);
    assert.equal(bodies.length, 1);
    assert.doesNotMatch(bodies[0], /input_video_reference|video_read/);
    assert.match(bodies[0], /input_image/);
    assert.equal(bodies[0].match(/input_audio/g)?.length, 2);
    assert.match(JSON.stringify(history), /input_video_reference/);
  });
});
