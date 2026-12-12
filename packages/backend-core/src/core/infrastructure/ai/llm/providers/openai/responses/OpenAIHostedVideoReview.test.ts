import { strict as assert } from 'node:assert';
import OpenAI from 'openai';
import type { ResponseCreateParamsNonStreaming, ResponseInput } from 'openai/resources/responses/responses.js';
import sinon from 'sinon';
import type { ToolExecutionContext } from '../../../../../../domain/models/tools/ToolExecutionContext.js';
import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import { OpenAIResponsesContextAdapter } from '../../../context/OpenAIResponsesContextAdapter.js';
import { OpenAIConversationMedia } from './OpenAIConversationMedia.js';
import { OpenAIHostedVideoFiles } from './OpenAIHostedVideoFiles.js';
import { HOSTED_REVIEW_TOKENS } from './OpenAIHostedVideoReview.js';

const model = 'gpt-6.3-astra';
const input: ResponseInput = [
  { role: 'user', content: [
    { type: 'input_text', text: 'Older private message' },
    { type: 'input_video_reference', execution: 'client', video_id: 'original' },
  ] },
  { role: 'assistant', content: 'Previous findings' },
  { role: 'user', content: [
    { type: 'input_text', text: 'Which shapes?' },
    { type: 'input_audio', audio_url: 'data:audio/wav;base64,YQ==' },
  ] },
];
const params: ResponseCreateParamsNonStreaming = {
  model, input, store: false, tools: [{ type: 'function', name: 'check', parameters: null, strict: false }],
};

function fixture(status = 'completed', text = 'Yellow square at zero seconds') {
  const bodies: ResponseCreateParamsNonStreaming[] = [];
  const client = new OpenAI({
    apiKey: 'fixture', baseURL: 'https://provider.invalid/v1',
    fetch: async (url, init) => {
      if (String(url) === 'data:,') return new Response();
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({
        object: 'response', status, usage: { input_tokens: 37, output_tokens: 12 },
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
      });
    },
  });
  const resolve = sinon.stub().resolves([{ type: 'video', mediaId: 'original' }]);
  const content = { resolveContentMedia: resolve } as unknown as ContentMediaService;
  const media = new OpenAIConversationMedia('owner', content, 'server', 3600, undefined, true);
  const files = sinon.createStubInstance(OpenAIHostedVideoFiles);
  files.resolve.resolves('file-test');

  return { client, bodies, resolve, media, files };
}

describe('Astra hosted review alongside GAIA tools', () => {
  afterEach(() => sinon.restore());

  it('separates hosted reading from client handoffs and accounts for the review once across tool rounds', async () => {
    const { client, media, files, bodies, resolve } = fixture();
    const settle = sinon.stub().resolves();
    const reserve = sinon.stub().resolves(settle);
    const context = { subagentBudget: true, reserveAdditionalModelRequest: reserve } as unknown as ToolExecutionContext;
    const original = JSON.stringify(params);

    const prepared = await media.prepareRequest(params, client, files, undefined, context);
    assert.deepEqual(prepared.tools, params.tools);
    assert.equal(prepared.service_tier, 'fast');
    assert.match(JSON.stringify(prepared.input), /Yellow square/);
    assert.match(JSON.stringify(prepared.input), /input_audio/);
    assert.doesNotMatch(JSON.stringify(prepared), /video_read|input_video_reference|file-test|original/);
    assert.equal(JSON.stringify(params), original);

    const continuation: ResponseInput = [
      ...input,
      { type: 'function_call_output', call_id: 'tool', output: 'Private result' },
      { role: 'user', content: 'Correct the failed tool arguments.' },
    ];
    const next = await media.prepareRequest({ ...params, input: continuation }, client, files, undefined, context);
    assert.match(JSON.stringify(next.input), /Private result/);
    assert.match(JSON.stringify(next.input), /Correct the failed tool arguments/);
    assert.match(JSON.stringify(next.input), /Yellow square/);
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0].tools, [{ type: 'video_read', execution: 'server' }]);
    assert.equal(bodies[0].store, false);
    assert.equal(bodies[0].service_tier, 'fast');
    assert.match(JSON.stringify(bodies[0]), /file-test/);
    assert.match(JSON.stringify(bodies[0]), /Which shapes/);
    assert.doesNotMatch(JSON.stringify(bodies[0]), /Private result|Older private|input_audio|Previous findings/);
    sinon.assert.calledOnceWithExactly(reserve, HOSTED_REVIEW_TOKENS);
    sinon.assert.calledOnceWithMatch(settle, { inputTokens: 37, outputTokens: 12 });
    sinon.assert.calledTwice(resolve);

    resolve.resolves([]);
    await assert.rejects(media.prepareRequest(params, client, files), /no longer available/);
    assert.equal(bodies.length, 1);
  });

  it('respects a lower captured output allowance when admitting the extra request', async () => {
    const { client, media, files, bodies } = fixture();
    const reserve = sinon.stub().resolves(sinon.stub().resolves());
    const context = { subagentBudget: true, reserveAdditionalModelRequest: reserve } as unknown as ToolExecutionContext;

    await media.prepareRequest({ ...params, max_output_tokens: 512 }, client, files, undefined, context);
    sinon.assert.calledOnceWithExactly(reserve, 512);
    assert.equal(bodies[0].max_output_tokens, 512);
  });

  it('keeps tool-free hosted video direct and does not mix in client reads', async () => {
    const { client, media, files, bodies } = fixture();
    const direct = await media.prepareRequest({ ...params, tools: [] }, client, files);
    assert.equal(bodies.length, 0);
    assert.deepEqual(direct.tools, [{ type: 'video_read', execution: 'server' }]);
    assert.match(JSON.stringify(direct.input), /file-test/);
  });

  it('does not reuse observations for a different question or file', async () => {
    const { client, media, files, bodies } = fixture();
    await media.prepareRequest(params, client, files);
    const next: ResponseInput = [...input, { role: 'user', content: 'How many?' }];
    media.attach([{ role: 'user', content: [{ type: 'text', text: 'How many?' }] }], next);
    await media.prepareRequest({ ...params, input: next }, client, files);
    assert.match(JSON.stringify(bodies[1]), /How many/);

    files.resolve.resolves('file-new');
    await media.prepareRequest({ ...params, input: next }, client, files);
    assert.equal(bodies.length, 3);
  });

  it('stops on cancellation, incomplete output or an empty review', async () => {
    const { client, media, files, bodies } = fixture();
    await assert.rejects(media.prepareRequest(params, client, files, AbortSignal.abort()), { name: 'AbortError' });
    assert.equal(bodies.length, 0);

    for (const failed of [fixture('incomplete'), fixture('completed', ' ')]) {
      await assert.rejects(failed.media.prepareRequest(params, failed.client, failed.files));
      assert.equal(failed.bodies.length, 1);
    }
  });

  it('reserves context for observations only on hosted turns with functions and video', async () => {
    const { client } = fixture();
    const count = async () => 100;
    const adapter = new OpenAIResponsesContextAdapter(
      client, model, 100000, 8192, null, params.tools!, count, undefined, undefined, undefined, true,
    );
    assert.equal(await adapter.countTokens(input), 100 + HOSTED_REVIEW_TOKENS);
    assert.equal(await adapter.countTokens(input.slice(1)), 100);
  });
});
