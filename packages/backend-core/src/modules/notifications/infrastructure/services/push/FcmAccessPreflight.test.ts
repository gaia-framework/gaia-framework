import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import {
  runFcmAccessPreflight,
  summarizeFcmAccessFailure,
} from './FcmAccessPreflight.js';

describe('runFcmAccessPreflight', () => {
  afterEach(() => sinon.restore());

  it('forces a fresh access token without returning it', async () => {
    const config = sinon.createStubInstance(ConfigService);
    const values = new Map<string, string>([
      ['notifications.push.fcm.credentialMode', 'azure_workload_identity'],
      ['notifications.push.fcm.projectId', 'gaia-framework-production'],
    ]);
    config.getOptionalString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return values.get(key);
    });
    const getAccessToken = sinon.stub().resolves('private-access-token');

    const result = await runFcmAccessPreflight(config, { getAccessToken });

    expect(result).to.deep.equal({
      authenticated: true,
      credentialMode: 'azure_workload_identity',
      projectId: 'gaia-framework-production',
    });
    expect(JSON.stringify(result)).not.to.contain('private-access-token');
    sinon.assert.calledOnceWithExactly(getAccessToken, true);
  });

  it('fails before requesting a token when the project is missing or malformed', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.returns(undefined);
    const getAccessToken = sinon.stub();

    await expectRejected(runFcmAccessPreflight(config, { getAccessToken }), 'FCM project ID is invalid');
    config.getOptionalString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return key.endsWith('projectId') ? 'INVALID_PROJECT' : undefined;
    });
    await expectRejected(runFcmAccessPreflight(config, { getAccessToken }), 'FCM project ID is invalid');
    sinon.assert.notCalled(getAccessToken);
  });

  it('summarizes credential stages without returning provider details', () => {
    const providerBody = 'private-provider-response';
    const subjectFailure = summarizeFcmAccessFailure(new Error('Azure managed identity is unavailable'));
    const stsFailure = summarizeFcmAccessFailure({
      config: { url: 'https://sts.googleapis.com/v1/token' },
      response: { data: { error_description: providerBody }, status: 400 },
    });
    const impersonationFailure = summarizeFcmAccessFailure({
      response: {
        config: {
          url: 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/sender@example.test:generateAccessToken',
        },
        data: { error: { message: providerBody } },
        status: 403,
      },
    });

    expect(subjectFailure).to.deep.equal({ authenticated: false, stage: 'azure_subject_token' });
    expect(stsFailure).to.deep.equal({
      authenticated: false,
      stage: 'google_sts',
      statusClass: 'http_4xx',
    });
    expect(impersonationFailure).to.deep.equal({
      authenticated: false,
      stage: 'service_account_impersonation',
      statusClass: 'http_4xx',
    });
    expect(JSON.stringify([subjectFailure, stsFailure, impersonationFailure])).not.to.contain(providerBody);
  });

  it('fails closed to an unknown stage for untrusted error shapes and URLs', () => {
    expect(summarizeFcmAccessFailure({
      config: { url: 'http://sts.googleapis.com/v1/token' },
      response: { status: 999, data: { token: 'private-token' } },
    })).to.deep.equal({ authenticated: false, stage: 'unknown' });

    const hostileFailure = new Proxy({}, {
      get() {
        throw new Error('private getter failure');
      },
      getPrototypeOf() {
        throw new Error('private prototype failure');
      },
      has() {
        throw new Error('private membership failure');
      },
    });
    expect(summarizeFcmAccessFailure(hostileFailure)).to.deep.equal({
      authenticated: false,
      stage: 'unknown',
    });
  });
});

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  let failure: unknown;
  try {
    await promise;
  } catch (error) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(Error);
  expect((failure as Error).message).to.equal(message);
}
