import { expect } from 'chai';
import { rejects } from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { GoogleVideoGenerationProvider } from './google/GoogleVideoGenerationProvider.js';
import { AzureVideoGenerationProvider } from './azure/AzureVideoGenerationProvider.js';

describe('Legacy video cancellation regression', () => {
  const sandbox = sinon.createSandbox();
  // Mock polling delays while leaving Node's stream and microtask scheduling intact.
  const fakePollingClock = () => sandbox.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });

  afterEach(() => sandbox.restore());

  it('distinguishes Veo quota rejection from ambiguous submission with one SDK request', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.returns('fixture-key');
    const transport = sandbox.stub(globalThis, 'fetch');
    for (const status of [429, 503]) {
      transport.resetHistory();
      transport.resolves(
        Response.json({ error: { code: status, message: 'Private failure' } }, { status }),
      );
      await rejects(
        new GoogleVideoGenerationProvider(config).generateVideo({
          prompt: 'Synthetic rejection fixture',
          model: 'google/veo-3.0-generate-preview',
        }),
        {
          code: status === 429 ? 'video_provider_rejected' : 'video_provider_failed',
          status: status === 429 ? 429 : 502,
          uncertain: status !== 429,
        },
      );
      expect(transport.calledOnce).to.equal(true);
    }
  });

  for (const model of ['azure/sora', 'azure/sora-2']) {
    it(`distinguishes ${model} quota rejection from ambiguous submission without polling`, async () => {
      const config = sandbox.createStubInstance(ConfigService);
      config.getString.returns('https://fixture.invalid');
      const transport = sandbox.stub(globalThis, 'fetch');
      for (const status of [429, 503]) {
        transport.resetHistory();
        transport.resolves(new Response('Private failure', { status }));
        await rejects(
          new AzureVideoGenerationProvider(config).generateVideo({
            prompt: 'Synthetic fixture',
            model,
          }),
          {
            code: status === 429 ? 'video_provider_rejected' : 'video_provider_failed',
            status: status === 429 ? 429 : 502,
            uncertain: status !== 429,
          },
        );
        expect(transport.calledOnce).to.equal(true);
      }
    });
  }

  for (const stage of ['poll', 'download'] as const) {

    it(`classifies Veo ${stage} failures after acceptance without another creation`, async () => {
      const clock = fakePollingClock();
      const config = sandbox.createStubInstance(ConfigService);
      config.getString.returns('fixture-key');
      const transport = sandbox.stub(globalThis, 'fetch');
      transport.onFirstCall().resolves(
        Response.json({
          name: 'operations/fixture',
          done: stage === 'download',
          ...(stage === 'download' && {
            response: {
              generateVideoResponse: {
                generatedSamples: [
                  { video: { uri: 'https://generativelanguage.googleapis.com/fixture?alt=media' } },
                ],
              },
            },
          }),
        }),
      );
      transport
        .onSecondCall()
        .resolves(
          Response.json({ error: { message: 'Private failure', code: 503 } }, { status: 503 }),
        );
      const rejected = rejects(
        new GoogleVideoGenerationProvider(config).generateVideo({
          prompt: 'Synthetic failure fixture',
          model: 'google/veo-3.0-generate-preview',
        }),
        { code: 'video_provider_failed', status: 502, uncertain: true },
      );
      for (let tick = 0; tick < 3 && transport.callCount < 2; tick++) {
        await clock.tickAsync(10_000);
      }
      expect(transport.callCount).to.equal(2);
      await rejected;
      expect(transport.callCount).to.equal(2);
      expect(transport.firstCall.args[1]?.method).to.equal('POST');
    });

    for (const model of ['azure/sora', 'azure/sora-2']) {
      it(`classifies ${model} ${stage} failures after acceptance without another creation`, async () => {
        const config = sandbox.createStubInstance(ConfigService);
        config.getString.returns('https://fixture.invalid');
        const transport = sandbox.stub(globalThis, 'fetch');
        transport.onFirstCall().resolves(Response.json({ id: 'fixture' }));
        if (stage === 'download')
          transport.onSecondCall().resolves(
            Response.json({
              status: model === 'azure/sora' ? 'succeeded' : 'completed',
              generations: [{ id: 'output' }],
            }),
          );
        transport
          .onCall(stage === 'poll' ? 1 : 2)
          .resolves(new Response('Private error', { status: 503 }));
        await rejects(
          new AzureVideoGenerationProvider(config).generateVideo({
            prompt: 'Synthetic fixture',
            model,
          }),
          {
            code: 'video_provider_failed',
            status: 502,
            uncertain: true,
          },
        );
        expect(transport.callCount).to.equal(stage === 'poll' ? 2 : 3);
        expect(transport.firstCall.args[1]?.method).to.equal('POST');
      });
    }
  }

  for (const model of ['azure/sora', 'azure/sora-2']) {
    it(`stops ${model} polling after acceptance without another request`, async () => {
      const config = sandbox.createStubInstance(ConfigService);
      config.getString.returns('https://fixture.invalid');
      const controller = new AbortController();
      const transport = sandbox.stub(globalThis, 'fetch');
      transport.onFirstCall().resolves(Response.json({ id: 'fixture' }));
      transport.onSecondCall().callsFake(async () => {
        setTimeout(() => controller.abort(), 10);

        return Response.json({ status: model === 'azure/sora' ? 'running' : 'in_progress' });
      });
      const provider = new AzureVideoGenerationProvider(config);

      await rejects(
        provider.generateVideo({ prompt: 'synthetic', model, abortSignal: controller.signal }),
        /outcome is uncertain/,
      );
      expect(transport.callCount).to.equal(2);

      const signal = transport.firstCall.args[1]?.signal;

      expect(transport.secondCall.args[1]?.signal).to.equal(signal);
      expect(signal?.aborted).to.equal(true);
    });

    it(`preserves ${model} original download bytes and passes the shared signal`, async () => {
      const config = sandbox.createStubInstance(ConfigService);
      config.getString.returns('https://fixture.invalid');
      const controller = new AbortController();
      const transport = sandbox.stub(globalThis, 'fetch');
      transport.onFirstCall().resolves(Response.json({ id: 'fixture' }));
      transport.onSecondCall().resolves(
        Response.json({
          status: model === 'azure/sora' ? 'succeeded' : 'completed',
          generations: [{ id: 'fixture-output' }],
        }),
      );
      transport.onThirdCall().resolves(new Response(new Uint8Array([1, 2])));
      const provider = new AzureVideoGenerationProvider(config);

      expect([
        ...(await provider.generateVideo({
          prompt: 'synthetic',
          model,
          abortSignal: controller.signal,
        })),
      ]).to.deep.equal([1, 2]);

      const signal = transport.firstCall.args[1]?.signal;

      expect(transport.getCalls().every((call) => call.args[1]?.signal === signal)).to.equal(true);

      controller.abort();

      expect(signal?.aborted).to.equal(true);
    });
  }

  it('rejects Azure cancellation before contacting the provider', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    const transport = sandbox.stub(globalThis, 'fetch');
    const controller = new AbortController();
    controller.abort();
    const provider = new AzureVideoGenerationProvider(config);

    await rejects(
      provider.generateVideo({ prompt: 'synthetic', abortSignal: controller.signal }),
      /Video generation was stopped/,
    );
    expect(transport.called).to.equal(false);
  });

  it('stops Veo polling promptly after creation without a second provider call', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.returns('fixture-key');
    const signal = new AbortController();
    const transport = sandbox.stub(globalThis, 'fetch').callsFake(async () => {
      // Abort after the operation has been accepted, while the poll wait is active.
      setTimeout(() => signal.abort(), 10);

      return Response.json({ name: 'operations/fixture', done: false });
    });
    const provider = new GoogleVideoGenerationProvider(config);

    await rejects(
      provider.generateVideo({ prompt: 'synthetic', abortSignal: signal.signal }),
      /outcome is uncertain/,
    );
    expect(transport.calledOnce).to.equal(true);
  });
});
