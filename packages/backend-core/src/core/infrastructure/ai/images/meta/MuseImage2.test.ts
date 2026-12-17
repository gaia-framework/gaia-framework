import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import sinon from 'sinon';
import { MetaImageEditingProvider } from '../editing/OpenAICompatibleImageEditingProvider.js';
import { MetaImageGenerationProvider } from './MetaImageGenerationProvider.js';
import { metaSafetyIdentifier } from '../../meta/MetaSafetyIdentifier.js';
import { validateImageSize } from '../../../../domain/models/images/ImageOutputOptions.js';

const model = 'meta/muse-image-2.0';
const owner = 'synthetic-owner';
const prompt = 'A geometric paper boat';
const rejected = { code: 'provider_request_rejected', retryable: false };
const invalidEdit = { code: 'image_edit_invalid_request' };

describe('Meta Muse Image 2', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.images.providers.meta.enabled').returns(true);
    config.getOptionalString.withArgs('ai.images.providers.meta.apiKey').returns('test-key');

    const generator = new MetaImageGenerationProvider(config);
    const editor = new MetaImageEditingProvider(config);
    const request = {
      model,
      prompt: 'Restyle @Image1',
      size: 'auto' as const,
      numberOfImages: 1,
      abortSignal: new AbortController().signal,
    };

    return { config, generator, editor, request };
  }

  function image(format: 'png' | 'jpeg' | 'webp', color = 'red') {
    return sharp({ create: { width: 513, height: 513, channels: 3, background: color } }).toFormat(format).toBuffer();
  }

  function respondWith(data: Buffer, count = 1) {
    const images = Array.from({ length: count }, () => ({ b64_json: data.toString('base64') }));

    return sandbox.stub(globalThis, 'fetch').callsFake(async url =>
      String(url) === 'data:,' ? new Response('') : Response.json({ data: images }));
  }

  it('advertises exact dimensions and ordered tags only on the new model', () => {
    const { config, generator, editor } = fixture();
    const [original, current] = generator.getModels();
    assert.equal(original.id, 'meta/muse-image-1.0');
    assert.equal(current.id, model);
    assert.deepEqual(current.capabilities.outputFormats, ['png', 'jpeg', 'webp']);

    const [first, second] = editor.getModels();
    assert.equal(first.sizeBehavior, 'aspect_ratio');
    assert.equal(first.capabilities?.referenceTagPrefix, undefined);
    assert.equal(second.id, model);
    assert.equal(second.sizeBehavior, 'dimensions');
    assert.equal(second.capabilities?.referenceTagPrefix, '@Image');
    assert.equal(second.maxInputImages, 10);
    assert.equal(second.maxOutputImages, 10);
    assert(!second.supportsMask);

    config.getOptionalString.withArgs('ai.images.providers.meta.apiKey').returns(' ');
    assert.deepEqual(generator.getModels(), []);
    assert.deepEqual(editor.getModels(), []);
  });

  it('counts pixels after rounding edges up without rounding the requested ratio or dimensions', () => {
    const { editor } = fixture();
    const { sizes, capabilities } = editor.getModels()[1];
    const validate = (size: string) => validateImageSize(size, sizes, capabilities?.customSize);

    for (const size of ['auto', '497x497', '513x513', '2144x2144', '4288x1072', '720x1280']) {
      validate(size);
    }

    for (const size of ['16x9', '496x512', '2145x2144', '4289x1073', '2001x500', '0x1280', '800x200']) {
      assert.throws(() => validate(size));
    }
  });

  for (const format of ['png', 'jpeg', 'webp'] as const) {
    it(`generates and combines ${format} images using authenticated identity and ordered file parts`, async () => {
      const { config, generator, editor, request } = fixture();
      config.getOptionalString.withArgs('ai.images.providers.meta.apiUrl').returns('https://meta.example.test/v1');
      const bytes = await image(format);
      const upstream = respondWith(bytes, 2);
      const options = { size: '513x513' as const, outputFormat: format, numberOfImages: 2 };
      const generated = await generator.generateImages({ model, prompt, ...options }, owner);

      assert.equal(generated.length, 2);
      assert.equal(generated[0], `data:image/${format};base64,${bytes.toString('base64')}`);
      const [url, init] = upstream.firstCall.args;
      assert.equal(String(url), 'https://meta.example.test/v1/images/generations');
      const id = metaSafetyIdentifier(owner);
      assert.match(id!, /^[a-f0-9]{64}$/);
      assert.notEqual(id, metaSafetyIdentifier('someone-else'));

      assert.deepEqual(JSON.parse(String(init?.body)), {
        model: 'muse-image-2.0',
        prompt,
        n: 2,
        size: '513x513',
        output_format: format,
        response_format: 'b64_json',
        safety_identifier: id,
      });

      const images = [
        { data: bytes, mimeType: `image/${format}` },
        { data: await image('png', 'blue'), mimeType: 'image/png' },
      ];
      const edited = await editor.editImages({
        ...request, ...options, images, prompt: 'Place @Image2 under @Image1',
      }, owner);

      assert.deepEqual(edited, [images[0], images[0]]);
      const calls = upstream.getCalls().filter(call => String(call.args[0]).endsWith('/images/edits'));
      assert.equal(calls.length, 1);
      const [editUrl, editInit] = calls[0].args;
      assert.equal(String(editUrl), 'https://meta.example.test/v1/images/edits');
      const body = editInit?.body as FormData;
      assert.equal(body.get('model'), 'muse-image-2.0');
      assert.equal(body.get('safety_identifier'), id);
      assert.equal(body.get('size'), options.size);
      assert.equal(body.get('output_format'), format);
      assert.equal(body.get('n'), '2');
      assert.equal(body.get('prompt'), 'Place @Image2 under @Image1');
      assert(!body.has('image[]'));

      const files = body.getAll('image') as File[];
      assert.equal(files.length, 2);
      for (const [index, file] of files.entries()) {
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), images[index].data);
        assert.equal(file.type, images[index].mimeType);
      }
    });
  }

  it('defaults to one PNG at automatic size and avoids creating a stateful provider conversation', async () => {
    const { generator } = fixture();
    const network = respondWith(await image('png'));
    await generator.generateImages({ model, prompt });
    assert.deepEqual(JSON.parse(String(network.firstCall.args[1]?.body)), {
      model: 'muse-image-2.0', prompt, n: 1, size: 'auto', output_format: 'png', response_format: 'b64_json',
    });
  });

  it('allows up to ten references and outputs with one request', async () => {
    const { editor, request } = fixture();
    const data = await image('png');
    const images = Array.from({ length: 10 }, () => ({ data, mimeType: 'image/png' }));
    const upstream = respondWith(data, 10);
    const edited = await editor.editImages({ ...request, prompt: 'Combine @Image10 and @Image1', images, numberOfImages: 10 });

    const form = upstream.getCalls().find(call => String(call.args[0]).endsWith('/images/edits'))?.args[1]?.body as FormData;
    assert.equal(form.getAll('image').length, 10);
    assert.equal(form.get('n'), '10');
    assert.equal(edited.length, 10);
  });

  it('rejects unsupported settings, invalid references and incorrect tags before dispatch', async () => {
    const { generator, editor, request } = fixture();
    const network = sandbox.stub(globalThis, 'fetch');

    for (const options of [
      { prompt: 'paint @Image1' }, { size: '2145x2144' }, { numberOfImages: 11 },
      { outputCompression: 75 }, { outputFormat: 'gif' }, { quality: 'high' }, { background: 'transparent' },
    ] as const) {
      await assert.rejects(generator.generateImages({ model, prompt, ...options }), rejected);
    }

    const source = { data: await image('png'), mimeType: 'image/png' };
    for (const options of [
      { mask: source }, { prompt: '@Image2' }, { prompt: '@Image0' }, { prompt: '@image1' },
      { prompt: '@Image01' }, { numberOfImages: 11 }, { images: Array(11).fill(source) },
      { size: '2145x2144' as const }, { quality: 'high' as const },
    ]) {
      await assert.rejects(editor.editImages({ ...request, images: [source], ...options }), invalidEdit);
    }
    sinon.assert.notCalled(network);
  });

  it('rejects a mismatched image format and never retries a paid request', async () => {
    const { generator } = fixture();
    const network = respondWith(await image('png'));

    await assert.rejects(generator.generateImages({ model, prompt, outputFormat: 'jpeg' }), {
      code: 'provider_unavailable', retryable: false,
    });
    sinon.assert.calledOnce(network);
  });
});
