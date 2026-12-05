import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { alibabaWorkspace } from './AlibabaWorkspace.js';
import { HappyHorseVideoProvider } from '../videos/alibaba/HappyHorseVideoProvider.js';
import { QwenImageEditingProvider, QwenImageGenerationProvider } from '../images/alibaba/QwenImageProviders.js';

describe('Alibaba media adapters', () => {
  const sandbox = sinon.createSandbox();
  const url = 'https://workspace.example/compatible-mode/v1';

  const config = () => {
    const service = sandbox.createStubInstance(ConfigService);

    for (const capability of ['images', 'videos']) {
      service.getOptionalBoolean.withArgs('ai.' + capability + '.providers.alibaba.enabled').returns(true);
      service.getOptionalString.withArgs('ai.' + capability + '.providers.alibaba.baseUrl').returns(url);
      service.getOptionalString.withArgs('ai.' + capability + '.providers.alibaba.apiKey').returns('test');
    }

    return service;
  };

  afterEach(() => sandbox.restore());

  it('uses separate workspace settings and refuses an incorrect transport URL', () => {
    const service = config();

    assert.equal(alibabaWorkspace(service, 'llm'), undefined);
    assert.equal(alibabaWorkspace(service, 'videos')?.dashScopeURL, 'https://workspace.example/api/v1');
    service.getOptionalString.withArgs('ai.images.providers.alibaba.baseUrl').returns('https://example.test/api/v1');

    assert.throws(() => alibabaWorkspace(service, 'images'), /Compatible Endpoint/);
  });

  it('does not send unsupported image formats, paid duplicates or masks', async () => {
    const service = config();
    const upstream = sandbox.stub(globalThis, 'fetch');
    const generation = new QwenImageGenerationProvider(service);

    await assert.rejects(generation.generateImages({prompt:'boat', numberOfImages:2}));
    await assert.rejects(generation.generateImages({prompt:'boat', outputFormat:'gif'}));

    const editor = new QwenImageEditingProvider(service);

    assert.equal(editor.getModels()[0].supportsMask, false);

    const image = {data: Buffer.from('reference'), mimeType:'image/png'};

    await assert.rejects(editor.editImages({model:editor.getModels()[0].id, prompt:'edit', size:'auto', numberOfImages:1,
      images:[image], mask:image, abortSignal:new AbortController().signal}));
    sinon.assert.notCalled(upstream);
  });

  it('never retries a rejected video submission', async () => {
    const submit = sandbox.stub(globalThis, 'fetch').resolves(new Response(null, {status:403}));
    const provider = new HappyHorseVideoProvider(config(), { fetch: sandbox.stub() });

    await assert.rejects(provider.generateVideo({model:provider.getModels()[0].id, prompt:'boat'}), {code:'video_provider_rejected'});
    sinon.assert.calledOnce(submit);
    assert.equal(submit.firstCall.args[0], 'https://workspace.example/api/v1/services/aigc/video-generation/video-synthesis');
  });
});
