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
    config.getOptionalString.withArgs('ai.images.providers.ideogram.apiUrl').returns('https://api.ideogram.ai/v2///');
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

  it('exports editable text as XML without markup or invalid characters', async () => {
    const { http, generator, source } = await fixture();
    const text = 'Harbor & <Lamps>' + String.fromCodePoint(0, 0xfffe, 0x1f6a2);
    http.callsFake(async () => Response.json({ data: [{
      base_image_url: 'https://media.example/background.png',
      is_image_safe: true,
      text_blocks: [{ text, x: 0, y: 0, width: 2, height: 1, alignment: 'left' }],
    }] }));

    const svg = await generator.createLayerDocument(source, signal);
    assert.ok(svg.includes('Harbor &amp; &lt;Lamps&gt;' + String.fromCodePoint(0x1f6a2)));
    assert.ok(!svg.includes(String.fromCodePoint(0)));
    assert.ok(!svg.includes(String.fromCodePoint(0xfffe)));
  });

  it('does not fetch media when the provider marks the result unsafe', async () => {
    const { http, download, generator } = await fixture();
    http.callsFake(async () => Response.json({ data: [{ url: 'https://media.example/image.png', is_image_safe: false }] }));
    await assert.rejects(generator.generateImages({ prompt: 'Paper boat' }), /did not return the requested media/);
    sinon.assert.notCalled(download);
  });

  it('advertises only enabled layer models and preserves design paint order, text and rotations', async () => {
    const { generator, source, http, download, config } = await fixture();
    const models = generator.getModels();
    assert.deepEqual(models.filter(m => m.capabilities.layerization).map(m => m.id),
      ['ideogram/ideogram-4-6', 'ideogram/ideogram-3']);

    const box = { x: 10, y: 20, width: 100, height: 40 };
    const design = {
      schema_version: 1,
      canvas: { width: 400, height: 200 },
      layers: [
        { type: 'image', box, image: { url: 'https://media.example/base.png' } },
        { type: 'image', box, image: { url: 'https://media.example/art.png' }, rotation: 15 },
        { type: 'container', box, style: { background_color: '#eeeebb', border_radius_px: 8 } },
        { type: 'text', box, text: 'Tide & <sun>', fill: { type: 'solid', color: '#111122' },
          font: { family: 'Ocean', size_px: 30, file_url: 'https://media.example/font' }, layout: { alignment: 'center' } },
      ],
    };
    http.callsFake(async () => Response.json({ data: [{ document: design, is_image_safe: true }] }));
    const { svg, hasEditableText } = await generator.layerize(source, { model: 'ideogram/ideogram-4-6', prompt: ' Keep boat together ' }, signal);
    const [url, init] = http.firstCall.args;
    assert.equal(url, 'https://api.ideogram.ai/v2/design/layerize/ideogram-4-6');
    const form = init?.body as FormData;
    assert.equal(form.get('editable_text'), 'true');
    assert.equal(form.get('prompt'), 'Keep boat together');
    sinon.assert.calledTwice(download);
    assert.match(svg, /background.*artwork-1.*rotate\(15 60 40\).*<rect.*<text.*Tide &amp; &lt;sun&gt;/);
    assert.ok(!svg.includes('media.example'));
    assert.equal(hasEditableText, true);

    // A successful design can still have rasterized lettering even with editable_text=true.
    const artwork = { ...design, layers: design.layers.slice(0, 2) };
    http.callsFake(async () => Response.json({ data: [{ document: artwork, is_image_safe: true }] }));
    const flat = await generator.layerize(source, { model: 'ideogram/ideogram-4-6', editableText: true }, signal);
    assert.equal(flat.hasEditableText, false);
    config.getOptionalBoolean.withArgs('ai.images.editing.enabled').returns(false);
    assert.ok(generator.getModels().every(model => !model.capabilities.layerization));
  });

  it('rejects designs exceeding the editor element limit before downloading assets', async () => {
    const { generator, source, http, download } = await fixture();
    const box = { x: 0, y: 0, width: 100, height: 50 };
    const image = { type: 'image', box, image: { url: 'https://media.example/base.png' } };
    const title = {
      type: 'text', box, text: 'a\n'.repeat(1996) + 'b',
      font: { family: 'Ocean', size_px: 12 }, layout: {},
      fill: { type: 'gradient', angle_deg: 0, stops: [{ color: '#111122', position: 0 }] },
    };
    // Each title has 1,997 text elements plus three gradient elements.
    const document = { schema_version: 1, canvas: box, layers: [image, title, title, title] };
    http.callsFake(async () => Response.json({ data: [{ document, is_image_safe: true }] }));

    await assert.rejects(generator.layerize(source, { model: 'ideogram/ideogram-4-6' }, signal), { statusCode: 413 });
    sinon.assert.notCalled(download);
  });

  it('validates the whole structured document before fetching any assets', async () => {
    const { generator, source, http, download } = await fixture();
    const box = { x: 0, y: 0, width: 20, height: 20 };
    const image = { type: 'image', box, image: { url: 'https://media.example/base.png' } };
    const valid = { schema_version: 1, canvas: { width: 20, height: 20 }, layers: [image, image] };
    const options = { model: 'ideogram/ideogram-4-6', editableText: false };
    for (const result of [
      { is_image_safe: false, document: valid },
      { is_image_safe: true, document: { ...valid, schema_version: 2 } },
      { is_image_safe: true, document: { ...valid, layers: [image, { type: 'script' }] } },
      { is_image_safe: true, document: { ...valid, layers: [image, { ...image, image: { url: 'file:///invalid' } }] } },
      { is_image_safe: true, document: { ...valid, canvas: { width: 16000, height: 16000 } } },
    ]) {
      http.callsFake(async () => Response.json({ data: [result] }));
      await assert.rejects(generator.layerize(source, options, signal));
    }
    const form = http.firstCall.args[1]?.body as FormData;
    assert.equal(form.get('editable_text'), 'false');
    assert.equal(form.has('prompt'), false);
    sinon.assert.notCalled(download);
  });
});
