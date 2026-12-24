import assert from 'node:assert/strict';
import sinon from 'sinon';
import { SilkComputeCatalog } from './SilkComputeCatalog.js';

const baseURL = 'https://example.test';
const model = {
  id: 'glm-5.4-uncensored',
  context_length: 1_048_576,
  max_completion_tokens: 131_072,
  reasoning_efforts: ['low', 'high', 'max'],
};

describe('Silk Compute discovery', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  it('uses the authenticated catalog and limits each model to its verified inputs and efforts', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(Response.json({ data: [
      model, { ...model, id: 'hy4-uncensored', max_completion_tokens: 65_536, reasoning_efforts: ['none', 'low'] },
      { ...model, id: 'glm-5.3-uncensored' }, { ...model, id: 'future', reasoning_efforts: ['unknown'] },
      { ...model, id: 'bad/model' }, model, { id: 'malformed' },
    ] }));
    const catalog = new SilkComputeCatalog(baseURL, 'test-key');
    const [models, second] = await Promise.all([catalog.list(), catalog.list()]);
    assert.equal(models, second);
    sinon.assert.calledOnce(fetch);
    assert.equal(fetch.firstCall.args[0], baseURL + '/models');
    assert.equal(new Headers(fetch.firstCall.args[1]?.headers).get('Authorization'), 'Bearer test-key');
    assert.equal(fetch.firstCall.args[1]?.redirect, 'error');
    assert.equal(models.length, 4);
    const [glm, hy, text, future] = models;
    assert.equal(glm.id, 'silkcompute/glm-5.4-uncensored');
    assert.equal(glm.providerModel, model.id);
    assert.equal(glm.maxContextLength, model.context_length);
    assert.equal(glm.supportsTools, true);
    assert.equal(glm.supportedHostedTools, undefined);
    assert.deepEqual(glm.supportedReasoningEfforts, ['low', 'high', 'max']);
    assert.deepEqual(hy.supportedReasoningEfforts, ['none', 'low']);
    assert.equal(hy.maxOutputTokens, 65_536);
    assert.deepEqual(glm.inputModalities, ['text', 'image']);
    assert.deepEqual(text.inputModalities, ['text']);
    assert.deepEqual(future.inputModalities, ['text']);
    assert.equal(future.supportsReasoning, false);
    assert.equal(future.supportedReasoningEfforts, undefined);
  });

  it('retries failures and refreshes retired routes after five minutes', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['Date'] });
    const fetch = sandbox.stub(globalThis, 'fetch');
    fetch.onFirstCall().resolves(new Response(null, { status: 403 }));
    fetch.onSecondCall().resolves(Response.json({ data: [model] }));
    fetch.onThirdCall().resolves(Response.json({ data: [] }));
    const catalog = new SilkComputeCatalog(baseURL, 'test-key');
    await assert.rejects(catalog.list(), { code: 'provider_access_denied' });
    assert.equal((await catalog.list()).length, 1);
    clock.tick(300_000);
    assert.deepEqual(await catalog.list(), []);
  });
});
