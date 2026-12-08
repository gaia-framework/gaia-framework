import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import sinon from 'sinon';
import { ViduImageEditingProvider, ViduImageGenerationProvider } from './ViduImages.js';

describe('Vidu Q2 images', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function setup() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.images.providers.vidu.apiKey').returns('test-key');
    config.getOptionalBoolean.withArgs('ai.images.providers.vidu.enabled').returns(true);
    const download = sandbox.stub();
    const generate = new ViduImageGenerationProvider(config, { fetch: download });
    const edit = new ViduImageEditingProvider(config, { fetch: download });
    return { generate, edit, download, config };
  }

  it('gates both image adapters independently of the video provider', () => {
    const { config, generate, edit } = setup();
    assert.equal(generate.getModels()[0].id, 'vidu/viduq2');
    assert.equal(edit.getModels()[0].supportsMask, false);

    config.getOptionalBoolean.withArgs('ai.images.providers.vidu.enabled').returns(false);
    assert.deepEqual(generate.getModels(), []);
    assert.deepEqual(edit.getModels(), []);
  });

  it('submits a single task for generation and a second task with the generated PNG for editing', async () => {
    const { generate, edit, download } = setup();
    const bytes = await sharp({ create: { width: 128, height: 128, channels: 3, background: 'red' } }).png().toBuffer();
    const fetch = sandbox.stub(globalThis, 'fetch');
    for (const [index, id] of ['original', 'edit'].entries()) {
      fetch.onCall(index * 2).resolves(Response.json({ task_id: id }));
      fetch.onCall(index * 2 + 1).resolves(Response.json({
        id, state: 'success', creations: [{ url: 'https://media.example/image.png' }],
      }));
    }
    download.resolves({ buffer: bytes });

    const [data] = await generate.generateImages({ prompt: 'A red teapot.' });
    assert.equal(data, 'data:image/png;base64,' + bytes.toString('base64'));
    const editInput = {
      prompt: 'Turn it blue.', images: [{ data: bytes, mimeType: 'image/png' }],
      model: 'vidu/viduq2', numberOfImages: 1, size: 'auto' as const, abortSignal: new AbortController().signal,
    };
    assert.deepEqual(await edit.editImages(editInput), editInput.images);

    assert.equal(String(fetch.firstCall.args[0]), 'https://api.vidu.com/ent/v2/reference2image');
    assert.deepEqual(JSON.parse(String(fetch.firstCall.args[1]?.body)), {
      prompt: 'A red teapot.', model: 'viduq2', resolution: '1080p',
    });
    assert.deepEqual(JSON.parse(String(fetch.thirdCall.args[1]?.body)).images, [data]);
    await assert.rejects(edit.editImages({ ...editInput, mask: editInput.images[0] }));
    await assert.rejects(edit.editImages({ ...editInput, images: [] }));
    await assert.rejects(edit.editImages({ ...editInput, prompt: 'x'.repeat(2001) }));
    assert.equal(fetch.callCount, 4);
  });
});
