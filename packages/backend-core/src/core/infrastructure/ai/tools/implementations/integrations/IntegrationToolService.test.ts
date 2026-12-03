import assert from "node:assert/strict";
import { expect } from 'chai';
import sinon from 'sinon';
import { IntegrationToolService } from './IntegrationToolService.js';
import { OAuthTokenAppService } from '../../../../../../modules/integrations/application/services/oauth/OAuthTokenAppService.js';
import { GoogleIntegrationServiceImpl } from '../../../../../../modules/integrations/application/services/google/GoogleIntegrationServiceImpl.js';
import { MicrosoftIntegrationServiceImpl } from '../../../../../../modules/integrations/application/services/microsoft/MicrosoftIntegrationServiceImpl.js';

describe('integration account management authority', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const tokens = sandbox.createStubInstance(OAuthTokenAppService);
    const google = sandbox.createStubInstance(GoogleIntegrationServiceImpl);
    const microsoft = sandbox.createStubInstance(MicrosoftIntegrationServiceImpl);

    return { tokens, google, microsoft, service: new IntegrationToolService(tokens, google, microsoft) };
  }

  for (const provider of ['mcp', 'mcp-user-server', 'MCP', '']) {
    it(`keeps generic account tools out of personal storage for '${provider}'`, async () => {
      const { service, tokens } = fixture();
      const expected = { statusCode: provider ? 403 : 400 };
      await assert.rejects(service.listIntegrations('owner', provider), expected);
      await assert.rejects(service.removeAccount('owner', provider, 'id'), expected);
      await assert.rejects(service.setPrimaryAccount('owner', provider, 'id'), expected);
      sinon.assert.notCalled(tokens.findAllByUser);
      sinon.assert.notCalled(tokens.getTokens);
      sinon.assert.notCalled(tokens.deleteTokens);
      sinon.assert.notCalled(tokens.setPrimaryAccount);
    });
  }

  it('routes each provider calendar default to its owner-aware application service', async () => {
    const { service, google, microsoft, tokens } = fixture();

    await service.setPrimaryAccount('owner', 'google', 'same-id', 'calendar');
    await service.setPrimaryAccount('owner', 'microsoft', 'same-id', 'calendar');

    sinon.assert.calledOnceWithExactly(google.setDefault, 'owner', 'calendar', 'same-id');
    sinon.assert.calledOnceWithExactly(microsoft.setDefault, 'owner', 'calendar', 'same-id');
    sinon.assert.notCalled(tokens.setPrimaryAccount);
  });

  it('does not treat a Microsoft account as a generic credential when disconnecting', async () => {
    const { service, microsoft, tokens } = fixture();

    await service.removeAccount('owner', 'microsoft', 'account');

    sinon.assert.calledOnceWithExactly(microsoft.disconnect, 'owner', 'account');
    sinon.assert.notCalled(tokens.getTokens);
    sinon.assert.notCalled(tokens.deleteTokens);
  });

  it('returns only canonical Microsoft account summaries instead of raw OAuth storage', async () => {
    const { service, microsoft, tokens } = fixture();
    microsoft.listAccounts.resolves({ accounts: [], defaults: { outlook: 'mail', onedrive: 'files' } });

    expect(JSON.parse(await service.listIntegrations('owner', 'microsoft'))).to.deep.equal({ accounts: [], defaults: { outlook: 'mail', onedrive: 'files' } });

    sinon.assert.calledOnceWithExactly(microsoft.listAccounts, 'owner');
    sinon.assert.notCalled(tokens.findAllByUser);
  });

  it('requires an explicit supported service rather than changing every Microsoft default', async () => {
    const { service, microsoft, tokens } = fixture();
    let error: unknown;

    try {
      await service.setPrimaryAccount('owner', 'microsoft', 'account', 'gmail');
    } catch (caught) {
      error = caught;
    }

    expect(error).to.be.instanceOf(Error);
    sinon.assert.notCalled(microsoft.setDefault);
    sinon.assert.notCalled(tokens.setPrimaryAccount);
  });
});
