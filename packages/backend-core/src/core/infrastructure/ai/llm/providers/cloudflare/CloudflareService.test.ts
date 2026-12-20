import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { CloudflareService } from './CloudflareService.js';
import { cloudflareModelInfo } from './CloudflareConfig.js';

use(chaiAsPromised);

describe('Cloudflare model validation', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('ai.llm.providers.cloudflare.accountId').returns('synthetic-account');
    config.getString.withArgs('ai.llm.providers.cloudflare.aiToken').returns('synthetic-token');
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    return new CloudflareService(logger, config);
  }

  it('rejects an unknown model before contacting the provider', async () => {
    const fetch = sandbox.stub(globalThis, 'fetch');
    await expect(fixture().performRequest([], 'unknown-model')).to.be.rejectedWith('Invalid model: unknown-model');
    sinon.assert.notCalled(fetch);
  });

  it('preserves the selected supported model, cancellation and response', async () => {
    const payload = { success: true, result: { response: 'fixture' } };
    const fetch = sandbox.stub(globalThis, 'fetch').resolves(new Response(JSON.stringify(payload)));
    const controller = new AbortController();
    expect(await fixture().performRequest([], cloudflareModelInfo[0].id, controller.signal)).to.deep.equal(payload);
    sinon.assert.calledOnce(fetch);
    const [url, options] = fetch.firstCall.args;
    expect(String(url)).to.include(cloudflareModelInfo[0].providerModel);
    expect(options?.signal).to.equal(controller.signal);
    expect(options?.body).to.equal(JSON.stringify({ messages: [], max_tokens: 1_992 }));
  });
});
