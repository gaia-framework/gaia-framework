import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import sinon from 'sinon';
import { IdeogramImageEditingProvider, IdeogramImageGenerationProvider } from './IdeogramImages.js';

describe('Ideogram images', () => {
  const sandbox = sinon.createSandbox();
  const signal = new AbortController().signal;

  afterEach(() => sandbox.restore());

  async function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.withArgs('ai.images.providers.ideogram.apiKey').returns('test-key');
    const data = await sharp({ create: { width: 2, height: 1, channels: 3, background: '#00aa44' } }).png().toBuffer();
    const source = { data, mimeType: 'image/png' };
    const download = sandbox.stub().resolves({ buffer: data });
    const media = { fetch: download };
    const http = sandbox.stub(globalThis, 'fetch').callsFake(async () => Response.json({
      data: [{ url: 'https://media.example/image.png', is_image_safe: true }],
    }));
    return { config, source, http, download, generator: new IdeogramImageGenerationProvider(config, media),
      editor: new IdeogramImageEditingProvider(config, media) };
  }

  it('requires configuration and sends the partner aspect ratio without changing the GAIA size API', async () => {
    const { config, http, generator } = await fixture();
    config.getOptionalBoolean.withArgs('ai.images.providers.ideogram.enabled').returns(false);
    assert.deepEqual(generator.getModels(), []);

    config.getOptionalBoolean.withArgs('ai.images.providers.ideogram.enabled').returns(true);
    const images = await generator.generateImages({ model: 'ideogram/nano-banana-2-1', prompt: 'Paper boat', size: '1536x1024' });
    assert.match(images[0], /^data:image\/png;base64,/);
    const [url, request] = http.firstCall.args;
    assert.equal(url, 'https://api.ideogram.ai/v2/image/generate/nano-banana-2-1');
    assert.deepEqual(JSON.parse(String(request?.body)), { prompt: 'Paper boat', aspect_ratio: '3:2' });
    assert.equal(request?.redirect, 'error');
  });

  it('saves the requested images in provider order', async () => {
    const { http, download, generator } = await fixture();
    http.callsFake(async () => Response.json({ data: [
      { url: 'https://media.example/first.png' },
      { url: 'https://media.example/second.png' },
    ] }));

    assert.equal((await generator.generateImages({ prompt: 'Paper boats', numberOfImages: 2 })).length, 2);
    assert.equal(JSON.parse(String(http.firstCall.args[1]?.body)).num_images, 2);
    assert.equal(download.firstCall.args[0], 'https://media.example/first.png');
    assert.equal(download.secondCall.args[0], 'https://media.example/second.png');
  });

  it('sends the documented upscale factor wire value', async () => {
    const { http, generator, source } = await fixture();
    await generator.generateFromSource({ prompt: 'Upscale', operation: 'upscale', size: '4x' }, source);
    const [url, request] = http.firstCall.args;
    assert.equal(url, 'https://api.ideogram.ai/v2/image/upscale/topaz-standard-2');
    assert.ok(request?.body instanceof FormData);
    assert.equal(request.body.get('upscale_factor'), 'x4');
  });

  for (const [id, reverse] of [['ideogram-4-6', true], ['gpt-image-2-5-flare', false]] as const) {
    it('translates the painted selection convention for ' + id, async () => {
      const { http, editor, source } = await fixture();
      const data = await sharp(Buffer.from([255, 0]), { raw: { width: 2, height: 1, channels: 1 } }).png().toBuffer();
      await editor.editImages({ model: 'ideogram/' + id, prompt: 'Recolor', images: [source],
        mask: { data, mimeType: 'image/png' }, size: 'auto', numberOfImages: 1, abortSignal: signal });
      const body = http.firstCall.args[1]?.body;
      assert.ok(body instanceof FormData);
      const mask = body.get('mask');
      assert.ok(mask instanceof Blob);
      const pixels = await sharp(Buffer.from(await mask.arrayBuffer())).greyscale().raw().toBuffer();
      assert.deepEqual([...pixels], reverse ? [0, 255] : [255, 0]);
    });
  }

  it('does not fetch media when the provider marks the result unsafe', async () => {
    const { http, download, generator } = await fixture();
    http.callsFake(async () => Response.json({ data: [{ url: 'https://media.example/image.png', is_image_safe: false }] }));
    await assert.rejects(generator.generateImages({ prompt: 'Paper boat' }), /did not return the requested media/);
    sinon.assert.notCalled(download);
  });
});
