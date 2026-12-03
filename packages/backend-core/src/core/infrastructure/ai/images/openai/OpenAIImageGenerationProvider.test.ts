import assert from 'node:assert/strict';
import OpenAI from 'openai';
import sharp from 'sharp';
import sinon from 'sinon';
import { OpenAIImageGenerationProvider } from './OpenAIImageGenerationProvider.js';
import { ConfigService } from '@gaia-framework/config';
import { animatedGifFixture } from '../AnimatedGifFixture.test-support.js';

describe('OpenAI image generation protocol', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  const create = () => new OpenAIImageGenerationProvider(new OpenAI({ apiKey: 'test-key' }));
  for (const model of ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
    for (const format of ['png', 'jpeg', 'webp'] as const) {
      it(`${model} serializes new options and preserves ${format} bytes`, async () => {
        const bytes = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#00000000' } }).toFormat(format).toBuffer();
        const network = sandbox.stub(globalThis, 'fetch').callsFake(async () => Response.json({ data: [{ b64_json: bytes.toString('base64') }] }));
        const input = { model: 'openai/' + model, prompt: 'Synthetic icon', quality: 'max' as const, size: '1536x864', outputFormat: format,
          background: format === 'jpeg' ? 'opaque' as const : 'transparent' as const, ...(format !== 'png' ? { outputCompression: 70 } : {}) };
        const result = await create().generateImages(input);
        const request = JSON.parse(String(network.firstCall.args[1]?.body));
        assert.deepEqual(request, { model, prompt: input.prompt, n: 1, size: input.size, quality: 'max',
          background: input.background, output_format: format, ...(format !== 'png' ? { output_compression: 70 } : {}) });
        assert.equal(String(network.firstCall.args[0]), 'https://api.openai.com/v1/images/generations');
        assert.equal(result[0], `data:image/${format};base64,${bytes.toString('base64')}`);
        sinon.assert.calledOnce(network);
      });
    }
  }
  it('uses Flare by default and advertises only supported generation models', async () => {
    const adapter = create();
    assert(adapter.getModels().some(model => model.id === 'openai/gpt-image-2.5-flare'));
    assert(adapter.getModels().some(model => model.id === 'openai/gpt-image-2.6-sunburst'));
    assert(adapter.getModels().every(model => model.type === 'image'));
    const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
    const network = sandbox.stub(globalThis, 'fetch').callsFake(async () => Response.json({ data: [{ b64_json: bytes.toString('base64') }] }));
    await adapter.generateImages({ prompt: 'test' });
    assert.equal(JSON.parse(String(network.firstCall.args[1]?.body)).model, 'gpt-image-2.5-flare');
  });
  it('serializes GPT Image 2.6 animation controls and preserves animated GIF bytes', async () => {
    const bytes = await animatedGifFixture([120, 120]);
    const network = sandbox.stub(globalThis, 'fetch').callsFake(async () => Response.json({ data: [{ b64_json: bytes.toString('base64') }] }));
    const result = await create().generateImages({ model: 'openai/gpt-image-2.6-flare', prompt: 'Animate this icon',
      size: 'auto', quality: 'low', outputFormat: 'gif', frameCount: 2, frameDurationMs: 120 });
    assert.deepEqual(JSON.parse(String(network.firstCall.args[1]?.body)), {
      model: 'gpt-image-2.6-flare', prompt: 'Animate this icon', n: 1, size: 'auto', quality: 'low',
      output_format: 'gif', frame_count: 2, frame_duration_ms: 120,
    });
    assert.equal(result[0], `data:image/gif;base64,${bytes.toString('base64')}`);
    sinon.assert.calledOnce(network);
  });
  it('rejects invalid options, exact-model mismatches, disabled/missing credentials and pre-cancellation before network I/O', async () => {
    const network = sandbox.stub(globalThis, 'fetch');
    const adapter = create();
    for (const options of [{ model: 'openai/not-a-model' }, { size: '512x512' }, { quality: 'max' as const, model: 'openai/gpt-image-2' },
      { outputFormat: 'gif' as const, model: 'openai/gpt-image-2.5-flare' },
      { outputFormat: 'gif' as const, model: 'openai/gpt-image-2.6-flare', size: '1536x864' },
      { outputFormat: 'gif' as const, model: 'openai/gpt-image-2.6-flare', frameCount: 1 },
      { outputFormat: 'jpeg' as const, background: 'transparent' as const }, { numberOfImages: 2, model: 'openai/dall-e-3' }]) {
      await assert.rejects(adapter.generateImages({ prompt: 'test', ...options }), { code: 'provider_request_rejected' });
    }
    await assert.rejects(adapter.generateImages({ prompt: 'test', abortSignal: AbortSignal.abort() }), { code: 'operation_cancelled' });
    const config = sandbox.createStubInstance(ConfigService); config.getOptionalBoolean.returns(false);
    assert.deepEqual(new OpenAIImageGenerationProvider(new OpenAI({ apiKey: 'test' }), config).getModels(), []);
    await assert.rejects(new OpenAIImageGenerationProvider(new OpenAI({ apiKey: 'test' }), config).generateImages({ prompt: 'test' }),
      { code: 'provider_unavailable', category: 'not_configured', statusCode: 503, retryable: false });
    config.getOptionalBoolean.returns(true); config.getOptionalString.returns('');
    await assert.rejects(new OpenAIImageGenerationProvider(new OpenAI({ apiKey: 'test' }), config).generateImages({ prompt: 'test' }),
      { code: 'provider_unavailable', category: 'not_configured', statusCode: 503, retryable: false });
    sinon.assert.notCalled(network);
  });
  it('rejects incomplete output and sanitizes failures without retrying', async () => {
    const network = sandbox.stub(globalThis, 'fetch');
    const adapter = create();
    for (const data of [[], [{}], [{ b64_json: 'PRIVATE' }]]) {
      network.callsFake(async () => Response.json({ data }));
      await assert.rejects(adapter.generateImages({ prompt: 'PRIVATE prompt' }), error => {
        assert.equal((error as { category: string }).category, 'invalid_response');
        assert(!String(error).includes('PRIVATE')); return true;
      });
    }
    for (const [status, code] of [[401, 'provider_authentication_failed'], [403, 'provider_access_denied'],
      [429, 'provider_rate_limited'], [400, 'provider_request_rejected'], [500, 'provider_unavailable']] as const) {
      network.callsFake(async () => Response.json({ error: { message: 'PRIVATE' } }, { status }));
      await assert.rejects(adapter.generateImages({ prompt: 'test' }), { code, retryable: false });
    }
    assert.equal(network.callCount, 8);
  });

  it('bounds a stalled response body after headers with a sanitized timeout', async () => {
    const deadline = new AbortController();
    sandbox.stub(AbortSignal, 'timeout').returns(deadline.signal);
    let released = false;
    const network = sandbox.stub(globalThis, 'fetch').callsFake(async () => {
      const response = new Response(new ReadableStream({ cancel() { released = true; } }), { headers: { 'content-type': 'application/json' } });
      setTimeout(() => deadline.abort(), 15);
      return response;
    });
    await assert.rejects(create().generateImages({ prompt: 'PRIVATE' }), { code: 'provider_timeout', retryable: false });
    assert(released); sinon.assert.calledOnce(network);
  });

  it('identifies content-policy failures without exposing the upstream payload', async () => {
    const network = sandbox.stub(globalThis, 'fetch').resolves(Response.json({
      error: { code: 'content_policy_violation', message: 'PRIVATE' },
    }, { status: 400 }));
    await assert.rejects(create().generateImages({ prompt: 'test' }), error => {
      assert.equal((error as { category: string }).category, 'content_policy');
      assert(!String(error).includes('PRIVATE')); return true;
    });
    sinon.assert.calledOnce(network);
  });
});
