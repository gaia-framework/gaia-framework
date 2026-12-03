import { expect } from 'chai';
import sinon from 'sinon';
import sharp from 'sharp';
import { ConfigService } from '@gaia-framework/config';
import { MetaImageGenerationProvider } from './MetaImageGenerationProvider.js';

describe('Meta image generation', () => {
  afterEach(() => sinon.restore());
  function fixture() {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.images.providers.meta.enabled').returns(true);
    config.getOptionalString.withArgs('ai.images.providers.meta.apiKey').returns('meta-key');
    return { config, provider: new MetaImageGenerationProvider(config) };
  }
  async function failure(operation: Promise<unknown>, code: string) {
    try { await operation; expect.fail('Expected rejection'); } catch (error) { expect(error).to.have.property('code', code); }
  }
  it('uses the exact Meta endpoint/model and validates decodable PNG output', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#0088cc' } }).png().toBuffer();
    const fetchStub = sinon.stub(globalThis, 'fetch').resolves(Response.json({ data: [{ b64_json: png.toString('base64') }] }));
    const { provider } = fixture();
    const output = await provider.generateImages({ prompt: 'Synthetic test', model: 'meta/muse-image-1.0', size: '1536x1024' });
    expect(output).to.have.length(1); expect(output[0]).to.match(/^data:image\/png;base64,/);
    const [url, init] = fetchStub.firstCall.args;
    expect(String(url)).to.equal('https://api.meta.ai/v1/images/generations');
    expect(new Headers(init?.headers).get('authorization')).to.equal('Bearer meta-key');
    expect(JSON.parse(String(init?.body))).to.deep.equal({ prompt: 'Synthetic test', model: 'muse-image-1.0', n: 1, size: '1536x1024', response_format: 'b64_json', output_format: 'png' });
  });
  it('rejects invalid settings and missing credentials without making network calls', async () => {
    const fetchStub = sinon.stub(globalThis, 'fetch');
    const { provider, config } = fixture();
    for (const options of [{ model: 'openai/gpt-image-2' }, { size: 'invalid' }, { numberOfImages: 11 }, { numberOfImages: 0 }]) await failure(provider.generateImages({ prompt: 'test', ...options }), 'provider_request_rejected');
    config.getOptionalString.withArgs('ai.images.providers.meta.apiKey').returns('');
    await failure(provider.generateImages({ prompt: 'test' }), 'provider_unavailable');
    config.getOptionalBoolean.withArgs('ai.images.providers.meta.enabled').returns(false);
    expect(provider.getModels()).to.deep.equal([]); sinon.assert.notCalled(fetchStub);
  });
  it('rejects missing, malformed, filtered, and mismatched output without raw error text', async () => {
    const fetchStub = sinon.stub(globalThis, 'fetch');
    const { provider } = fixture();
    for (const data of [[], [{}], [{ b64_json: 'PRIVATE' }], [{ url: 'https://provider.example/temporary' }]]) {
      fetchStub.resolves(Response.json({ data }));
      await failure(provider.generateImages({ prompt: 'test' }), 'provider_unavailable');
    }
    fetchStub.resolves(Response.json({ error: { message: 'PRIVATE INPUT' } }, { status: 401 }));
    await failure(provider.generateImages({ prompt: 'test' }), 'provider_authentication_failed');
  });
  it('forwards cancellation and makes no retry', async () => {
    const { provider } = fixture();
    const controller = new AbortController();
    const fetchStub = sinon.stub(globalThis, 'fetch').callsFake(async (_url, init) => {
      controller.abort();
      expect(init?.signal?.aborted).to.equal(true);
      throw new DOMException('PRIVATE', 'AbortError');
    });
    await failure(provider.generateImages({ prompt: 'test', abortSignal: controller.signal }), 'operation_cancelled');
    sinon.assert.calledOnce(fetchStub);
  });
});
