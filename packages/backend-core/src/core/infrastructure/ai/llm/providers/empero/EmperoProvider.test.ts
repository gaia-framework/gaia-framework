import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { parseEmperoCatalog, EmperoCatalog } from './EmperoCatalog.js';
import { EmperoLLMProvider } from './EmperoLLMProvider.js';
import { hasToolCoordinator } from '../../../../../domain/services/runs/RunToolApprovalProviderCapability.js';

const row = { id: 'empero/otter-alpha', name: 'Otter', kind: 'chat', input_modalities: ['text', 'image'], supports_tools: true, supports_reasoning: true, context_length: 2752512, max_output_tokens: 128000 };

describe('Empero Responses discovery', () => {
  afterEach(() => sinon.restore());

  it('keeps the native model IDs, namespaces routed models and excludes speech', () => {
    const models = parseEmperoCatalog({ data: [row, { ...row, id: 'other/text', input_modalities: ['text'], supports_tools: false }, { ...row, kind: 'speech', id: 'empero/pivo-v1' }, {}] });
    assert.deepEqual(models.map(m => [m.id, m.providerModel]), [
      ['empero/otter-alpha', 'empero/otter-alpha'], ['empero/other/text', 'other/text'],
    ]);
    assert.deepEqual(models[0].inputModalities, ['text','image']);
    assert.equal(models[0].maxContextLength, 2752512);
    assert.equal(models[0].maxOutputTokens, 128000);
    assert.equal(models[0].supportsReasoning, true);
    assert.deepEqual(models[1].inputModalities, ['text']);
    assert.equal(models[1].supportsTools, false);
  });

  it('coalesces discovery using the public endpoint and never sends the inference key', async () => {
    const fetch = sinon.stub(globalThis, 'fetch').resolves(Response.json({ data: [row] }));
    const catalog = new EmperoCatalog('https://example.test/v1');
    const [first, second] = await Promise.all([catalog.list(), catalog.list()]);
    assert.equal(first, second);
    assert.equal(await catalog.list(), first);
    sinon.assert.calledOnce(fetch);
    assert.equal(fetch.firstCall.args[0], 'https://example.test/v1/models');
    assert.equal(new Headers(fetch.firstCall.args[1]?.headers).has('Authorization'), false);
  });

  it('disables inference and discovery when no key is configured', async () => {
    const cfg = sinon.createStubInstance(ConfigService);
    const provider = new EmperoLLMProvider(cfg, null!, null!, null!, null!);
    const fetch = sinon.stub(globalThis, 'fetch');
    assert.equal(hasToolCoordinator(provider), true);
    assert.deepEqual(await provider.getModels(), []);
    await assert.rejects(provider.getResponse({ model: row.id, userId: 'test', messages: [] }), { code: 'provider_authentication_failed' });
    sinon.assert.notCalled(fetch);
  });
});
