import 'reflect-metadata';
import assert from 'node:assert/strict';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import sharp from 'sharp';
import { TogetherImageGenerationProvider } from './TogetherImageGenerationProvider.js';

describe('Together AI image generation', () => {
  afterEach(() => sinon.restore());

  it('uses the selected route size format and returns a decoded PNG', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.returns('fixture-key');

    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } }).jpeg().toBuffer();
    const send = sinon.stub(globalThis, 'fetch').resolves(Response.json({ data: [{ b64_json: image.toString('base64') }] }));
    const provider = new TogetherImageGenerationProvider(config);

    const [result] = await provider.generateImages({
      model: 'togetherai/black-forest-labs/FLUX.1-kontext-pro', prompt: 'Create a blue circle.', size: '1536x1024',
    });
    const body = JSON.parse(String(send.firstCall.args[1]?.body));

    assert.equal(body.aspect_ratio, '3:2');
    assert.equal(body.width, undefined);
    assert.equal(body.response_format, 'base64');
    assert.match(result, /^data:image\/png;base64,/);
    assert.equal((await sharp(Buffer.from(result.split(',')[1], 'base64')).metadata()).format, 'png');
  });

  it('reports access denied for an organization that blocks passthrough', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getOptionalString.returns('fixture-key');
    sinon.stub(globalThis, 'fetch').resolves(Response.json({ error: { code: 'third_party_data_sharing_blocked' } }, { status: 403 }));
    const provider = new TogetherImageGenerationProvider(config);

    await assert.rejects(provider.generateImages({ prompt: 'Create a blue circle.' }), { code: 'provider_access_denied' });
  });
});
