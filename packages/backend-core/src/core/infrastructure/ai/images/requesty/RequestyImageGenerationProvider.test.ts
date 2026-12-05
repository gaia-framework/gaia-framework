import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import sinon from 'sinon';
import { RequestyImageGenerationProvider } from './RequestyImageGenerationProvider.js';

describe('Requesty image generation', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.images.providers.requesty.enabled').returns(true);
    config.getOptionalString.withArgs('ai.images.providers.requesty.apiKey').returns('fixture-key');
    config.getOptionalString.withArgs('ai.images.providers.requesty.apiUrl').returns('https://router.eu.requesty.ai/v1');

    return { config, provider: new RequestyImageGenerationProvider(config) };
  }

  it('requires the image setting and a key even when chat is enabled', () => {
    const { config, provider } = fixture();
    config.getOptionalBoolean.withArgs('ai.llm.providers.requesty.enabled').returns(true);
    config.getOptionalBoolean.withArgs('ai.images.providers.requesty.enabled').returns(false);
    assert.deepEqual(provider.getModels(), []);

    config.getOptionalBoolean.withArgs('ai.images.providers.requesty.enabled').returns(true);
    config.getOptionalString.withArgs('ai.images.providers.requesty.apiKey').returns('');
    assert.deepEqual(provider.getModels(), []);
  });

  it('offers the verified Gemini routes and omits automatic size from Vertex requests', async () => {
    const { provider } = fixture();
    const routes = provider.getModels().filter(model => model.providerModel.startsWith('vertex/'));

    assert.deepEqual(routes.map(model => model.providerModel).sort(), [
      'vertex/gemini-3.1-flash-image@eu',
      'vertex/google/gemini-2.5-flash-image',
      'vertex/google/gemini-3.1-flash-image',
    ]);

    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
    const upstream = sandbox.stub(globalThis, 'fetch').callsFake(async () =>
      Response.json({ data: [{ b64_json: png.toString('base64') }] }));

    for (const route of routes) {
      await provider.generateImages({ model: route.id, prompt: 'Two circles' });

      const body = JSON.parse(String(upstream.lastCall.args[1]?.body));

      assert.equal(body.model, route.providerModel);
      assert.equal(Object.hasOwn(body, 'size'), false);
    }
  });

  it('uses the regional Images API and retains validated image bytes', async () => {
    const { provider } = fixture();
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
    const upstream = sandbox.stub(globalThis, 'fetch').resolves(Response.json({
      data: [{ b64_json: png.toString('base64') }],
    }));

    const result = await provider.generateImages({
      model: provider.getModels()[0].id,
      prompt: 'A red cube',
      size: '1024x1024',
      quality: 'low',
    });

    const [url, options] = upstream.firstCall.args;
    assert.equal(String(url), 'https://router.eu.requesty.ai/v1/images/generations');
    assert.deepEqual(JSON.parse(String(options?.body)), {
      model: 'openai/gpt-image-2',
      prompt: 'A red cube',
      size: '1024x1024',
      n: 1,
      quality: 'low',
      output_format: 'png',
      response_format: 'b64_json',
    });
    assert.deepEqual(result, ['data:image/png;base64,' + png.toString('base64')]);
  });
});
