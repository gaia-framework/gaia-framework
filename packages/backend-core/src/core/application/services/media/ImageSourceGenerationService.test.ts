import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ImageSourceGenerationService } from './ImageSourceGenerationService.js';

describe('image generation with a saved source', () => {
  function fixture(operations: string[] = ['upscale', 'layers', 'cutout']) {
    const generateFromSource = sinon.stub().resolves(['data:image/png;base64,fixture']);
    const inputs = { authorize: sinon.stub().resolves([{ id: 'source' }]), read: sinon.stub().resolves([{ data: Buffer.from('image'), mimeType: 'image/png' }]) };
    const provider = { generateFromSource, getModels: () => [{ id: 'model', capabilities: { sourceOperations: operations } }] };
    const service = new ImageSourceGenerationService({ getService: () => provider } as never, inputs as never,
      { getCapabilities: () => ({ enabled: true, limits: { concurrency: 2, timeoutMs: 10000 } }) } as never);
    return { service, inputs, generateFromSource };
  }

  it('opens layer documents only through the owned image’s enabled layer-capable provider', async () => {
    for (const model of ['google/nano-banana-3', 'vertex/nano-banana-3', 'ideogram/ideogram-4-6']) {
      const provider = {
        getModels: () => [{ id: model, capabilities: { supportsLayerEditor: true } }],
        createLayerDocument: sinon.stub().resolves('scene'),
      };
      const getService = sinon.stub().returns(provider);
      const inputs = { authorize: sinon.stub().resolves([{ generationModel: model }]), read: sinon.stub().resolves(['source']) };
      const service = new ImageSourceGenerationService({ getService } as never, inputs as never,
        { getCapabilities: () => ({ enabled: true, limits: { concurrency: 2, timeoutMs: 10000 } }) } as never);
      const signal = new AbortController().signal;
      assert.equal(await service.createLayerDocument('owner', 'source', signal), 'scene');
      sinon.assert.calledWithExactly(inputs.authorize, 'owner', ['source'], undefined);
      sinon.assert.calledWithExactly(getService, model);
      inputs.authorize.resolves([{ generationModel: 'unavailable/model' }]);
      await assert.rejects(service.createLayerDocument('owner','source',signal), /unavailable for layer editing/);
      inputs.authorize.rejects(new Error('Access denied'));
      await assert.rejects(service.createLayerDocument('someone-else','source',signal), /Access denied/);
      sinon.assert.calledOnce(provider.createLayerDocument);
      sinon.assert.calledOnce(inputs.read);
    }
  });

  const request = { operation: 'upscale' as const, sourceMediaId: 'source', model: 'model', prompt: '' };
  const scope = { conversationId: 'chat', runId: 'run', messageIds: ['message'] };

  it('uses the authenticated owner and run scope before reading the selected bytes', async () => {
    const { service, inputs, generateFromSource } = fixture();
    const result = await service.generate('owner', request, scope);
    assert.equal(result.length, 1);
    sinon.assert.calledOnceWithExactly(inputs.authorize, 'owner', ['source'], scope);
    sinon.assert.callOrder(inputs.authorize, inputs.read, generateFromSource);
  });

  it('does not dispatch after denied authorization or a cancelled request', async () => {
    const { service, inputs, generateFromSource } = fixture();
    inputs.authorize.rejects(new Error('Unavailable'));
    await assert.rejects(service.generate('owner', request, scope), /Unavailable/);
    await assert.rejects(service.generate('owner', { ...request, abortSignal: AbortSignal.abort() }, scope));
    sinon.assert.notCalled(inputs.read);
    sinon.assert.notCalled(generateFromSource);
  });

  it('rejects an unsupported model and incompatible options before loading media', async () => {
    const { service, inputs } = fixture([]);
    await assert.rejects(service.generate('owner', request), /does not support/);
    sinon.assert.notCalled(inputs.authorize);

    const supported = fixture();
    await assert.rejects(supported.service.generate('owner', { ...request, numberOfImages: 2 }), /image count/);
    sinon.assert.notCalled(supported.inputs.authorize);
  });

  it('queues a burst until admission and cancels without reading or dispatching a queued upload', async () => {
    let release!: (value: string) => void;
    let notify!: () => void;
    const gate = new Promise<string>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { notify = resolve; });
    const layerize = sinon.stub().callsFake(async () => {
      notify();
      return { svg: await gate, hasEditableText: false };
    });
    const inputs = { authorize: sinon.stub().resolves([{ id: 'source' }]), read: sinon.stub().resolves(['image']) };
    const provider = { layerize, getModels: () => [{ id: 'model', capabilities: { layerization: 'design' } }] };
    const service = new ImageSourceGenerationService({ getService: () => provider } as never, inputs as never,
      { getCapabilities: () => ({ enabled: true, limits: { concurrency: 1, timeoutMs: 10000 } }) } as never);
    const dispatch = sinon.stub().resolves();
    const run = (signal = new AbortController().signal) =>
      service.prepareLayerDocument('owner', 'source', signal, { model: 'model' }, scope, dispatch);

    const first = run();
    await started;
    const cancelled = new AbortController();
    const second = run(cancelled.signal);
    const third = run();
    await assert.rejects(run(), { code: 'image_edit_busy' });
    cancelled.abort();
    await assert.rejects(second, { name: 'AbortError' });
    sinon.assert.calledOnce(inputs.read);
    sinon.assert.calledOnce(dispatch);

    release('svg');
    assert.deepEqual((await Promise.all([first, third])).map(document => document.svg), ['svg', 'svg']);
    sinon.assert.calledTwice(layerize);
    sinon.assert.calledTwice(dispatch);
    sinon.assert.calledWithExactly(inputs.authorize, 'owner', ['source'], scope);
  });

  it('rejects unsupported extraction routes and guards the provider even after reading a valid source', async () => {
    const layerize = sinon.stub();
    const inputs = { authorize: sinon.stub().resolves([{ id: 'source' }]), read: sinon.stub().resolves(['image']) };
    const provider = { layerize, getModels: () => [{ id: 'text', capabilities: { layerization: 'text' } }] };
    const service = new ImageSourceGenerationService({ getService: () => provider } as never, inputs as never,
      { getCapabilities: () => ({ enabled: true, limits: { concurrency: 1, timeoutMs: 10000 } }) } as never);
    const signal = new AbortController().signal;
    await assert.rejects(service.createLayerDocument('owner', 'source', signal, { model: 'other' }));
    await assert.rejects(service.createLayerDocument('owner', 'source', signal, { model: 'text', editableText: false }));
    sinon.assert.notCalled(inputs.read);
    const revoked = sinon.stub().rejects(new Error('Approval withdrawn'));
    await assert.rejects(service.prepareLayerDocument('owner', 'source', signal, { model: 'text' }, scope, revoked), /withdrawn/);
    sinon.assert.calledOnce(inputs.read);
    sinon.assert.notCalled(layerize);
  });
});
