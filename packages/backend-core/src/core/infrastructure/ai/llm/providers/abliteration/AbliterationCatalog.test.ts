import assert from 'node:assert/strict';
import sinon from 'sinon';
import { AbliterationCatalog } from './AbliterationCatalog.js';

const baseModel = {
  id: 'abliterated-model',
  display_name: 'Abliterated Model',
  access: { available: true, locked: false },
  is_ready: true,
  input_modalities: ['text', 'image'],
  output_modalities: ['text'],
  supported_features: ['tools', 'reasoning', 'web_search'],
  context_length: 262144,
  max_output_length: 262134,
};
const arlen = {
  ...baseModel,
  id: 'arlen-1',
  display_name: 'arlen-1',
  context_length: 1_048_576,
  max_output_length: 1_048_576,
};
const largeV2 = {
  ...baseModel,
  id: 'abliterated-model-large-v2',
  display_name: 'Abliterated Large v2',
  input_modalities: ['text'],
};
const largeFlash = { ...baseModel, id: 'abliterated-model-large-flash', display_name: 'Abliterated Large Flash' };

describe('Abliteration AI model discovery', () => {
  const sandbox = sinon.createSandbox();
  const baseURL = 'https://example.test/v1';
  afterEach(() => sandbox.restore());

  it('authenticates one shared catalog request and maps the supported routes', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({
      data: [baseModel, largeV2, largeFlash, arlen, { ...baseModel, id: 'abliterated-model-large' }, { id: 'invalid' }],
    }));
    const catalog = new AbliterationCatalog(baseURL, 'project-fixture');
    const [first, second] = await Promise.all([catalog.list(), catalog.list()]);
    assert.equal(first, second);
    assert.equal(await catalog.list(), first);
    sinon.assert.calledOnce(fetch);
    assert.equal(fetch.firstCall.args[0], baseURL + '/models');
    assert.equal(fetch.firstCall.args[1]?.redirect, 'error');
    assert.equal(new Headers(fetch.firstCall.args[1]?.headers).get('Authorization'), 'Bearer project-fixture');
    assert.deepEqual(first.map(model => model.id), [baseModel, largeV2, largeFlash, arlen].map(model => 'abliteration/' + model.id));
    assert.equal(first[0].providerModel, baseModel.id);
    assert.deepEqual(first[0].inputModalities, ['text', 'image']);
    assert.deepEqual(first[1].inputModalities, ['text']);
    assert.equal(first[0].maxContextLength, baseModel.context_length);
    assert.equal(first[0].maxOutputTokens, baseModel.max_output_length);
    assert.equal(first[0].supportsTools, true);
    assert.equal(first[0].supportedHostedTools, undefined);
    assert.deepEqual(first[0].supportedReasoningEfforts, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(first[1].supportedReasoningEfforts, ['low', 'high', 'max']);
    assert.deepEqual(first[2].supportedReasoningEfforts, ['none', 'low', 'high', 'max']);
  });

  it('maps Arlen reasoning and vision while respecting the project output limit', async () => {
    sandbox.stub(globalThis, 'fetch').resolves(Response.json({
      data: [{ ...arlen, max_output_length: 131_072 }],
    }));
    const [model] = await new AbliterationCatalog(baseURL, 'project-fixture').list();
    assert.equal(model.id, 'abliteration/arlen-1');
    assert.equal(model.providerModel, arlen.id);
    assert.deepEqual(model.supportedReasoningEfforts, ['none', 'low', 'high', 'max']);
    assert.deepEqual(model.inputModalities, ['text', 'image']);
    assert.equal(model.supportsTools, true);
    assert.equal(model.maxContextLength, 1_048_576);
    assert.equal(model.maxOutputTokens, 131_072);
  });

  it('excludes locked and unready routes and drops capabilities the project does not advertise', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({ data: [
      { ...baseModel, access: { available: true, locked: true } },
      { ...largeV2, is_ready: false },
      { ...arlen, access: { available: false, locked: false } },
      { ...largeFlash, supported_features: [] },
    ] }));
    const models = await new AbliterationCatalog(baseURL, 'project-fixture').list();
    assert.equal(models.length, 1);
    assert.equal(models[0].providerModel, largeFlash.id);
    assert.equal(models[0].supportsTools, false);
    assert.equal(models[0].supportedReasoningEfforts, undefined);
    sinon.assert.calledOnce(fetch);
  });

  it('retries discovery after a failed request without caching an empty catalog', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(Response.json({}, { status: 401 }));
    fetch.onSecondCall().resolves(Response.json({ data: [baseModel] }));
    const catalog = new AbliterationCatalog(baseURL, 'project-fixture');
    await assert.rejects(catalog.list(), { code: 'provider_authentication_failed' });
    assert.equal((await catalog.list()).length, 1);
  });
});
