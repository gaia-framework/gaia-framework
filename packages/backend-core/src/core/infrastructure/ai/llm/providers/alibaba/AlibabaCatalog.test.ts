import assert from 'node:assert/strict';
import sinon from 'sinon';
import { AlibabaCatalog } from './AlibabaCatalog.js';

describe('Alibaba Responses discovery', () => {
  afterEach(() => sinon.restore());

  it('coalesces requests and exposes only supported Responses models from this workspace', async () => {
    const upstream = sinon.stub(globalThis, 'fetch').resolves(Response.json({ data:
      ['qwen4-max', 'qwen3.8-flash', 'qwen3.5-plus', 'qwen-image-3.0', 'qwen3-asr-flash', 'qwen-mt-plus'].map(id => ({ id })) }));
    const catalog = new AlibabaCatalog();
    const workspace = { baseURL: 'https://workspace.example/compatible-mode/v1', apiKey: 'test' };

    const [a, b] = await Promise.all([catalog.list(workspace), catalog.list(workspace)]);

    assert.deepEqual(a.map(row => row.id), ['alibaba/qwen4-max', 'alibaba/qwen3.8-flash']);
    assert.equal(a[0].maxContextLength, 1_000_000);
    assert.equal(a[0].maxOutputTokens, 262_144);
    assert.equal(a[0].defaultSettings?.maxTokens, 131_072);
    assert.equal(a[1].maxOutputTokens, 131_072);
    assert.deepEqual(b, a);
    assert.equal(upstream.callCount, 1);
    assert.equal(upstream.firstCall.args[0], workspace.baseURL + '/models');
  });

  it('keeps the last catalog during an outage and clears it when workspace access is revoked', async () => {
    const now = sinon.stub(Date, 'now').returns(0);
    const upstream = sinon.stub(globalThis, 'fetch');
    upstream.onFirstCall().resolves(Response.json({ data: [{ id: 'qwen4-max' }] }));
    upstream.onSecondCall().resolves(new Response(null, { status: 503 }));
    upstream.onThirdCall().resolves(new Response(null, { status: 403 }));
    const catalog = new AlibabaCatalog();
    const workspace = { baseURL: 'https://workspace.example/compatible-mode/v1', apiKey: 'test' };

    const models = await catalog.list(workspace);

    assert.equal(models.length, 1);

    now.returns(300_000);

    assert.deepEqual(await catalog.list(workspace), models);

    now.returns(330_000);

    assert.deepEqual(await catalog.list(workspace), []);
  });

  it('offers no speculative models on an unauthorized cold start', async () => {
    sinon.stub(globalThis, 'fetch').resolves(new Response(null, { status: 403 }));

    assert.deepEqual(await new AlibabaCatalog().list({ baseURL: 'https://example.test', apiKey: 'test' }), []);
  });
});
