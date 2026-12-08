import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { alibabaWorkspace } from './AlibabaWorkspace.js';
import { AlibabaVideoProvider } from '../videos/alibaba/AlibabaVideoProvider.js';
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

  it('polls the same long Wan task across a transient failure without resubmitting', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const deadline = sandbox.spy(AbortSignal, 'timeout');
    const taskId = 'test-wan-job';
    const task = (status: string, url?: string) => Response.json({ output: { task_id: taskId, task_status: status, video_url: url } });
    const transport = sandbox.stub(globalThis, 'fetch');
    transport.onFirstCall().resolves(task('PENDING'));
    transport.onSecondCall().resolves(new Response(null, { status: 503 }));
    transport.onThirdCall().rejects(new TypeError('fetch failed'));
    transport.callsFake(async () => clock.now < 11 * 60_000
      ? task('RUNNING')
      : task('SUCCEEDED', 'https://media.example/long.mp4'));
    const mp4 = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]);
    const download = sandbox.stub().resolves({ buffer: mp4 });
    const provider = new AlibabaVideoProvider(config(), { fetch: download });
    const result = provider.generateVideo({ model: 'alibaba/happywan', prompt: 'Sailing', duration: 45 });
    await clock.tickAsync(11 * 60_000 + 1);
    assert.deepEqual(await result, mp4);
    assert.equal(deadline.firstCall.args[0], 60 * 60_000);
    const [submit, ...polls] = transport.getCalls();
    assert.equal(submit.args[1]?.method, 'POST');
    assert.equal(polls.length, 44);
    for (const poll of polls) {
      assert.equal(poll.args[1]?.method ?? 'GET', 'GET');
      assert.equal(poll.args[0], 'https://workspace.example/api/v1/tasks/' + taskId);
    }
    sinon.assert.calledOnce(download);
  });

  it('never retries a rejected video submission', async () => {
    const submit = sandbox.stub(globalThis, 'fetch').resolves(new Response(null, {status:403}));
    const provider = new AlibabaVideoProvider(config(), { fetch: sandbox.stub() });

    await assert.rejects(provider.generateVideo({model:provider.getModels()[0].id, prompt:'boat'}), {code:'video_provider_rejected'});
    sinon.assert.calledOnce(submit);
    assert.deepEqual(JSON.parse(String(submit.firstCall.args[1]?.body)), {
      model: 'happyhorse-1.1-t2v', input: {prompt:'boat'}, parameters:{resolution:'720P',duration:5},
    });
    assert.equal(submit.firstCall.args[0], 'https://workspace.example/api/v1/services/aigc/video-generation/video-synthesis');
  });
});
