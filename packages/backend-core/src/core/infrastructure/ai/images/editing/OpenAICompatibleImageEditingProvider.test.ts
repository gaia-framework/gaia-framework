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
    expect(fixture('openai').adapter.getModels().every(model => model.supportsMask === true)).to.equal(true);
    expect(fixture('meta').adapter.getModels()[0].supportsMask).to.be.undefined;
  });

  function fixture(provider: 'openai' | 'meta' | 'requesty') {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.returns('fixture-secret');
    config.getOptionalString.withArgs('ai.images.providers.meta.apiUrl').returns(undefined);
    config.getOptionalString.withArgs('ai.images.providers.requesty.apiUrl').returns('https://router.eu.requesty.ai/v1');

    const adapter = new OpenAICompatibleImageEditingProvider(config, provider);
    return { adapter, config, model: adapter.getModels()[0].id };
  }

  it('offers the new Requesty routes for single-image edits and rejects masks before dispatch', async () => {
    const { adapter } = fixture('requesty');
    const models = adapter.getModels();
    const additions = models.filter(model => model.id !== 'requesty/openai/gpt-image-2');

    expect(additions.map(model => model.id)).to.have.members([
      'requesty/azure/openai/gpt-image-1',
      'requesty/azure/openai/gpt-image-1.5',
      'requesty/azure/openai/gpt-image-2',
      'requesty/vertex/google/gemini-2.5-flash-image',
      'requesty/vertex/google/gemini-3.1-flash-image',
      'requesty/vertex/gemini-3.1-flash-image@eu',
      'requesty/azure/mai-image-2.5',
      'requesty/openai/gpt-image-2.5-flare',
      'requesty/openai/gpt-image-2.5-sunburst',
    ]);

    const input = { mimeType: 'image/png' as const, data: await png() };
    const fetch = sandbox.stub(globalThis, 'fetch');

    for (const model of additions) {
      expect(model).to.include({ supportsMask: false, maxInputImages: 1, maxOutputImages: 1 });

      await reject(adapter.editImages({
        model: model.id,
        images: [input],
        mask: input,
        prompt: 'Change the selected area',
        numberOfImages: 1,
        size: 'auto',
        abortSignal: new AbortController().signal,
      }), 'image_edit_invalid_request');
    }

    expect(fetch.called).to.equal(false);
  });

  it('lets Vertex choose the edit dimensions when the user selects automatic sizing', async () => {
    const { adapter } = fixture('requesty');
    const bytes = await png();
    const upstream = sandbox.stub(globalThis, 'fetch').callsFake(async input => {
      if (String(input) === 'data:,') {
        return new Response('');
      }

      return Response.json({ data: [{ b64_json: bytes.toString('base64') }] });
    });

    await adapter.editImages({
      model: 'requesty/vertex/gemini-3.1-flash-image@eu',
      prompt: 'Make it green',
      images: [{ mimeType: 'image/png', data: bytes }],
      numberOfImages: 1,
      size: 'auto',
      abortSignal: new AbortController().signal,
    });

    const request = upstream.getCalls().find(call => String(call.args[0]).endsWith('/images/edits'));
    const body = request?.args[1]?.body as FormData;

    expect(body.get('model')).to.equal('vertex/gemini-3.1-flash-image@eu');
    expect(body.has('size')).to.equal(false);
  });

  async function reject(promise: Promise<unknown>, code: string) {
    try { await promise; expect.fail('Expected rejection'); } catch (error) { expect(error).to.have.property('code', code); expect(String(error)).not.to.contain('PRIVATE'); }
  }

  for (const name of ['openai', 'meta', 'requesty'] as const) {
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
      const endpoints = {
        meta: 'https://api.meta.ai/v1',
        openai: 'https://api.openai.com/v1',
        requesty: 'https://router.eu.requesty.ai/v1',
      };
      expect(String(url)).to.equal(endpoints[name] + '/images/edits');

      const form = request!.body as FormData;
      expect(form.has('mask')).to.equal(false);
      expect(form.get('size')).to.equal('auto');
      expect(form.get('model')).to.equal(model.slice(name.length + 1));
      expect(form.get('output_format')).to.equal('png');
      expect(form.get('response_format')).to.equal(name === 'openai' ? null : 'b64_json');

      const uploads = form.getAll(count === 2 && name !== 'meta' ? 'image[]' : 'image') as File[];
      expect(uploads).to.have.length(count);
      for (const upload of uploads) expect(Buffer.from(await upload.arrayBuffer())).to.deep.equal(bytes);
      for (const key of ['previous_response_id', 'file_id', 'store', 'input_fidelity']) expect(form.has(key)).to.equal(false);
    });
  }
  it('sends an oriented first source and an inverse-alpha mask without changing supplemental references', async () => {
    const target = await sharp({ create: { width: 1, height: 3, channels: 3, background: 'red' } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const mask = await sharp(Buffer.from([0, 128, 255]), { raw: { width: 3, height: 1, channels: 1 } }).png().toBuffer();
    const reference = await png();
    const fetch = sandbox.stub(globalThis, 'fetch').callsFake(async url => String(url) === 'data:,'
      ? new Response('') : Response.json({ data: [{ b64_json: reference.toString('base64') }] }));
    const { adapter, model } = fixture('openai');
    await adapter.editImages({ model, images: [{ mimeType: 'image/jpeg', data: target }, { mimeType: 'image/png', data: reference }],
      mask: { mimeType: 'image/png', data: mask }, prompt: 'Paint the selected area blue', size: 'auto', numberOfImages: 1,
      abortSignal: new AbortController().signal });
    const requests = fetch.getCalls().filter(call => String(call.args[0]) !== 'data:,');
    expect(requests).to.have.length(1);
    const form = requests[0].args[1]!.body as FormData;
    expect(form.get('size')).to.equal('auto'); // A 3×1 target is below this editor’s output limit.
    const [first, second] = form.getAll('image[]') as File[];
    expect(first.type).to.equal('image/png');
    expect(await sharp(Buffer.from(await first.arrayBuffer())).metadata()).to.include({ width: 3, height: 1, format: 'png' });
    expect(Buffer.from(await second.arrayBuffer())).to.deep.equal(reference);
    const selection = form.get('mask') as File;
    expect(selection.type).to.equal('image/png');
    const decoder = sharp(Buffer.from(await selection.arrayBuffer()));
    expect(await decoder.metadata()).to.include({ width: 3, height: 1, hasAlpha: true });
    expect([...await decoder.extractChannel('alpha').raw().toBuffer()]).to.deep.equal([255, 127, 0]);
  });

  it('sends exact source dimensions for automatic painted edits and preserves an explicitly requested output size', async () => {
    const model = 'openai/gpt-image-2.6-flare';
    const { adapter } = fixture('openai');
    const smallOutput = await png();
    const sizes: string[] = [];
    sandbox.stub(globalThis, 'fetch').callsFake(async (url, init) => {
      if (String(url) === 'data:,') return new Response('');
      sizes.push(String((init!.body as FormData).get('size')));
      return Response.json({ data: [{ b64_json: smallOutput.toString('base64') }] });
    });
    for (const [width, height, requested] of [[1024, 1024, 'auto'], [768, 1024, 'auto'], [768, 1024, '1536x1024']] as const) {
      const raw = sharp({ create: { width: height, height: width, channels: 3, background: 'blue' } });
      const target = await raw.withMetadata({ orientation: 6 }).jpeg().toBuffer();
      const mask = await sharp({ create: { width, height, channels: 3, background: 'white' } }).png().toBuffer();
      await adapter.editImages({ model, images: [{ mimeType: 'image/jpeg', data: target }], mask: { mimeType: 'image/png', data: mask },
        prompt: 'Paint the selection', size: requested, numberOfImages: 1, abortSignal: new AbortController().signal });
    }
    expect(sizes).to.deep.equal(['1024x1024', '768x1024', '1536x1024']);
  });

  it('rejects unsupported masked edits and mismatched dimensions before submission', async () => {
    const network = sandbox.stub(globalThis, 'fetch');
    const bytes = await png();
    const selection = { data: await sharp({ create: { width: 4, height: 4, channels: 3, background: 'white' } }).png().toBuffer(),
      mimeType: 'image/png' };
    const input = { images: [{ data: bytes, mimeType: 'image/png' }], mask: selection, prompt: 'Edit the selection',
      numberOfImages: 1, size: 'auto' as const, abortSignal: new AbortController().signal };
    const meta = fixture('meta');
    await reject(meta.adapter.editImages({ ...input, model: meta.model }), 'image_edit_invalid_request');
    const openai = fixture('openai');
    await reject(openai.adapter.editImages({ ...input, model: openai.model }), 'image_edit_invalid_request');
    await reject(openai.adapter.editImages({ ...input, model: 'openai/gpt-image-2.6-sunburst', outputFormat: 'gif' }), 'image_edit_invalid_request');
    sinon.assert.notCalled(network);
  });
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
