import { expect } from 'chai';
import sinon from 'sinon';
import sharp from 'sharp';
import { ConfigService } from '@gaia-framework/config';
import { animatedGifFixture } from '../AnimatedGifFixture.test-support.js';
import { OpenAICompatibleImageEditingProvider } from './OpenAICompatibleImageEditingProvider.js';

describe('Image editing provider protocol', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  const png = () => sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
  it('retains readable names and exact model identities in the editing catalog', () => {
    expect(fixture('openai').adapter.getModels().map(({ id, displayName }) => [id, displayName])).to.deep.equal([
      ['openai/gpt-image-2', 'GPT Image 2'], ['openai/gpt-image-2.5-flare', 'GPT Image 2.5 Flare'],
      ['openai/gpt-image-2.5-sunburst', 'GPT Image 2.5 Sunburst'],
      ['openai/gpt-image-2.6-flare', 'GPT Image 2.6 Flare'],
      ['openai/gpt-image-2.6-sunburst', 'GPT Image 2.6 Sunburst'],
    ]);
    expect(fixture('meta').adapter.getModels()[0]).to.include({ id: 'meta/muse-image-1.0', displayName: 'Muse Image 1.0' });
  });
  function fixture(provider: 'openai' | 'meta') {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.returns('fixture-secret');
    const adapter = new OpenAICompatibleImageEditingProvider(config, provider);
    return { adapter, config, model: adapter.getModels()[0].id };
  }
  async function reject(promise: Promise<unknown>, code: string) {
    try { await promise; expect.fail('Expected rejection'); } catch (error) { expect(error).to.have.property('code', code); expect(String(error)).not.to.contain('PRIVATE'); }
  }
  for (const name of ['openai', 'meta'] as const) {
    for (const count of [1, 2]) it(`${name} sends ${count} ordered image files, exact model and no provider references`, async () => {
      const bytes = await png();
      const fetchStub = sandbox.stub(globalThis, 'fetch').callsFake(async input => String(input) === 'data:,'
        ? new Response('') : Response.json({ data: [{ b64_json: bytes.toString('base64') }] }));
      const { adapter, model } = fixture(name);
      const output = await adapter.editImages({ model, images: Array.from({ length: count }, () => ({ data: bytes, mimeType: 'image/png' })),
        prompt: 'Make it blue', numberOfImages: 1, size: 'auto', abortSignal: new AbortController().signal });
      expect(output[0].mimeType).to.equal('image/png');
      const requests = fetchStub.getCalls().filter(call => String(call.args[0]) !== 'data:,');
      expect(requests).to.have.length(1);
      const [url, request] = requests[0].args;
      expect(String(url)).to.equal(name === 'meta' ? 'https://api.meta.ai/v1/images/edits' : 'https://api.openai.com/v1/images/edits');
      const form = request!.body as FormData;
      expect(form.get('model')).to.equal(model.split('/')[1]);
      expect(form.get('output_format')).to.equal('png');
      expect(form.get('response_format')).to.equal(name === 'meta' ? 'b64_json' : null);
      const uploads = form.getAll(count === 2 && name === 'openai' ? 'image[]' : 'image') as File[];
      expect(uploads).to.have.length(count);
      for (const upload of uploads) expect(Buffer.from(await upload.arrayBuffer())).to.deep.equal(bytes);
      for (const key of ['previous_response_id', 'file_id', 'store', 'input_fidelity']) expect(form.has(key)).to.equal(false);
    });
  }
  it('fails closed for a Nano Banana model and missing credentials without network access', async () => {
    const fetchStub = sandbox.stub(globalThis, 'fetch');
    const { adapter, config, model } = fixture('meta');
    const input = { model, images: [{ data: await png(), mimeType: 'image/png' }], prompt: 'edit', numberOfImages: 1, size: 'auto' as const, abortSignal: new AbortController().signal };
    await reject(adapter.editImages({ ...input, model: 'google/gemini-3.1-flash-image' }), 'image_edit_unavailable');
    config.getOptionalString.returns('');
    await reject(adapter.editImages(input), 'image_edit_unavailable');
    sinon.assert.notCalled(fetchStub);
  });
  for (const model of ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
    for (const format of ['png', 'jpeg', 'webp'] as const) it(model + ' edits with explicit ' + format + ' controls', async () => {
      const bytes = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#00000000' } }).toFormat(format).toBuffer();
      const network = sandbox.stub(globalThis, 'fetch').callsFake(async url => String(url) === 'data:,' ? new Response('') : Response.json({ data: [{ b64_json: bytes.toString('base64') }] }));
      const { adapter } = fixture('openai');
      const output = await adapter.editImages({ model: 'openai/' + model, images: [{ data: await png(), mimeType: 'image/png' }],
        prompt: 'test', numberOfImages: 1, size: '1536x864', quality: 'xhigh', outputFormat: format,
        background: format === 'jpeg' ? 'opaque' : 'transparent', ...(format !== 'png' ? { outputCompression: 70 } : {}), abortSignal: new AbortController().signal });
      expect(output[0].data).to.deep.equal(bytes);
      const calls = network.getCalls().filter(call => String(call.args[0]) !== 'data:,');
      expect(calls).to.have.length(1);
      const form = calls[0].args[1]!.body as FormData;
      expect(form.get('model')).to.equal(model);
      expect(form.get('quality')).to.equal('xhigh');
      expect(form.get('size')).to.equal('1536x864');
      expect(form.get('output_format')).to.equal(format);
      expect(form.get('output_compression')).to.equal(format === 'png' ? null : '70');
    });
  }
  it('edits still references into an animated GPT Image 2.6 GIF', async () => {
    const bytes = await animatedGifFixture([140, 140]);
    const network = sandbox.stub(globalThis, 'fetch').callsFake(async url => String(url) === 'data:,' ? new Response('')
      : Response.json({ data: [{ b64_json: bytes.toString('base64') }] }));
    const { adapter } = fixture('openai');
    const output = await adapter.editImages({ model: 'openai/gpt-image-2.6-sunburst',
      images: [{ data: await png(), mimeType: 'image/png' }], prompt: 'Animate this image', numberOfImages: 1,
      size: 'auto', outputFormat: 'gif', frameCount: 2, frameDurationMs: 140, abortSignal: new AbortController().signal });
    expect(output[0]).to.deep.equal({ data: bytes, mimeType: 'image/gif' });
    const calls = network.getCalls().filter(call => String(call.args[0]) !== 'data:,');
    expect(calls).to.have.length(1);
    const form = calls[0].args[1]!.body as FormData;
    expect(form.get('model')).to.equal('gpt-image-2.6-sunburst');
    expect(form.get('output_format')).to.equal('gif');
    expect(form.get('frame_count')).to.equal('2');
    expect(form.get('frame_duration_ms')).to.equal('140');
    expect(form.get('output_compression')).to.be.null;
  });
  it('rejects static-only custom dimensions for GIF editing before network access', async () => {
    const network = sandbox.stub(globalThis, 'fetch');
    const { adapter } = fixture('openai');
    await reject(adapter.editImages({ model: 'openai/gpt-image-2.6-flare',
      images: [{ data: await png(), mimeType: 'image/png' }], prompt: 'Animate this image', numberOfImages: 1,
      size: '1536x864', outputFormat: 'gif', abortSignal: new AbortController().signal }), 'image_edit_invalid_request');
    sinon.assert.notCalled(network);
  });
  it('rejects filtered/malformed outputs and sanitizes errors without retries', async () => {
    const fetchStub = sandbox.stub(globalThis, 'fetch');
    const { adapter, model } = fixture('openai');
    const input = { model, images: [{ data: await png(), mimeType: 'image/png' }], prompt: 'edit', numberOfImages: 1, size: 'auto' as const, abortSignal: new AbortController().signal };
    for (const data of [[], [{}], [{ b64_json: 'PRIVATE' }], [{ url: 'https://private.invalid/image' }]]) {
      fetchStub.resolves(Response.json({ data }));
      await reject(adapter.editImages(input), 'image_edit_invalid_output');
    }
    fetchStub.resolves(Response.json({ error: { message: 'PRIVATE PAYLOAD' } }, { status: 500 }));
    await reject(adapter.editImages(input), 'image_edit_outcome_unknown');
    expect(fetchStub.callCount).to.equal(5);
  });
  it('honors an already-cancelled input without starting the provider', async () => {
    const fetchStub = sandbox.stub(globalThis, 'fetch');
    const { adapter, model } = fixture('meta');
    try { await adapter.editImages({ model, images: [{ data: await png(), mimeType: 'image/png' }], prompt: 'edit', numberOfImages: 1, size: 'auto', abortSignal: AbortSignal.abort() }); } catch (error) { expect(error).to.have.property('name', 'AbortError'); }
    sinon.assert.notCalled(fetchStub);
  });

  it('sanitizes a content-policy refusal without retrying', async () => {
    const network = sandbox.stub(globalThis, 'fetch').callsFake(async url => String(url) === 'data:,' ? new Response('')
      : Response.json({ error: { code: 'content_policy_violation', message: 'PRIVATE' } }, { status: 400 }));
    const { adapter, model } = fixture('openai');
    await reject(adapter.editImages({ model, images: [{ data: await png(), mimeType: 'image/png' }], prompt: 'test',
      numberOfImages: 1, size: 'auto', abortSignal: new AbortController().signal }), 'image_edit_content_filtered');
    expect(network.getCalls().filter(call => String(call.args[0]) !== 'data:,')).to.have.length(1);
  });
});
