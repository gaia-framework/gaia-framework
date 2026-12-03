import { expect } from 'chai';
import sinon from 'sinon';
import { AzureManagedIdentitySubjectTokenSupplier } from './AzureManagedIdentitySubjectTokenSupplier.js';

describe('AzureManagedIdentitySubjectTokenSupplier', () => {
  afterEach(() => sinon.restore());

  it('retrieves and caches a managed-identity token without exposing its header', async () => {
    const token = `header.${'a'.repeat(100)}.signature`;
    const fetchStub = sinon.stub().callsFake(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      expect(url.searchParams.get('resource')).to.equal('api://gaia-fcm-federation');
      expect(new Headers(init?.headers).get('X-IDENTITY-HEADER')).to.equal('rotating-secret');
      return new Response(JSON.stringify({ access_token: token, expires_in: 3600 }), { status: 200 });
    });
    const supplier = new AzureManagedIdentitySubjectTokenSupplier(
      'api://gaia-fcm-federation',
      fetchStub as typeof fetch,
      { IDENTITY_ENDPOINT: 'http://127.0.0.1:41741/MSI/token', IDENTITY_HEADER: 'rotating-secret' },
    );

    const [first, second] = await Promise.all([supplier.getSubjectToken(), supplier.getSubjectToken()]);
    expect(first).to.equal(token);
    expect(second).to.equal(token);
    sinon.assert.calledOnce(fetchStub);
  });

  it('accepts the App Service link-local managed-identity endpoint', async () => {
    const token = `header.${'b'.repeat(100)}.signature`;
    const fetchStub = sinon.stub().resolves(
      new Response(JSON.stringify({ access_token: token, expires_in: 3600 }), { status: 200 }),
    );
    const supplier = new AzureManagedIdentitySubjectTokenSupplier(
      'api://gaia-fcm-federation',
      fetchStub as typeof fetch,
      {
        IDENTITY_ENDPOINT: 'http://169.254.129.3/MSI/token',
        IDENTITY_HEADER: 'rotating-secret',
      },
    );

    expect(await supplier.getSubjectToken()).to.equal(token);
    sinon.assert.calledOnce(fetchStub);
  });

  it('accepts a bracketed IPv6 loopback managed-identity endpoint', async () => {
    const token = `header.${'c'.repeat(100)}.signature`;
    const fetchStub = sinon.stub().resolves(
      new Response(JSON.stringify({ access_token: token, expires_in: 3600 }), { status: 200 }),
    );
    const supplier = new AzureManagedIdentitySubjectTokenSupplier(
      'api://gaia-fcm-federation',
      fetchStub as typeof fetch,
      { IDENTITY_ENDPOINT: 'http://[::1]:41741/MSI/token', IDENTITY_HEADER: 'rotating-secret' },
    );

    expect(await supplier.getSubjectToken()).to.equal(token);
    sinon.assert.calledOnce(fetchStub);
  });

  it('rejects non-loopback identity endpoints before making a request', async () => {
    const fetchStub = sinon.stub();
    const supplier = new AzureManagedIdentitySubjectTokenSupplier(
      'api://gaia-fcm-federation',
      fetchStub as typeof fetch,
      { IDENTITY_ENDPOINT: 'https://evil.example/token', IDENTITY_HEADER: 'secret' },
    );

    let failure: unknown;
    try {
      await supplier.getSubjectToken();
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include('endpoint is invalid');
    sinon.assert.notCalled(fetchStub);
  });

  for (const endpoint of [
    'http://169.254.169.254/metadata/identity/oauth2/token',
    'http://169.254.130.3/MSI/token',
    'http://169.254.129.3.evil.com/MSI/token',
    'http://169.254.129.3/metadata/identity/oauth2/token',
  ]) {
    it(`rejects non-App-Service link-local identity endpoint ${endpoint}`, async () => {
      const fetchStub = sinon.stub();
      const supplier = new AzureManagedIdentitySubjectTokenSupplier(
        'api://gaia-fcm-federation',
        fetchStub as typeof fetch,
        { IDENTITY_ENDPOINT: endpoint, IDENTITY_HEADER: 'secret' },
      );

      let failure: unknown;
      try {
        await supplier.getSubjectToken();
      } catch (error) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.include('endpoint is invalid');
      sinon.assert.notCalled(fetchStub);
    });
  }
});
