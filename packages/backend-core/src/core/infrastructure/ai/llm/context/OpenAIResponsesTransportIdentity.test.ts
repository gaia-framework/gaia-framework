import assert from 'node:assert/strict';
import { fingerprintResponsesTransport } from './OpenAIResponsesTransportIdentity.js';
import { RunContextManagementError } from '../../../../domain/errors/RunContextManagementError.js';

describe('Responses transport identity', () => {
  const client = { baseURL: 'https://provider.example/v1', organization: null, project: null };
  const model = 'deployment-a';

  it('normalizes endpoint authority and trailing slashes without changing path identity', () => {
    const fingerprint = fingerprintResponsesTransport(client, model);
    assert.equal(fingerprintResponsesTransport({ ...client, baseURL: 'https://PROVIDER.example:443/v1///' }, model), fingerprint);
    assert.notEqual(fingerprintResponsesTransport({ ...client, baseURL: 'https://provider.example/V1' }, model), fingerprint);
    assert.notEqual(fingerprintResponsesTransport({ ...client, baseURL: 'https://provider.example/v1%2F' }, model), fingerprint);
  });

  it('normalizes a large trailing slash suffix without a backtracking regular expression', () => {
    const suffix = '/'.repeat(250_000);
    assert.equal(fingerprintResponsesTransport({ ...client, baseURL: client.baseURL + suffix }, model),
      fingerprintResponsesTransport(client, model));
  });

  it('separates deployment, endpoint, organization and project identities', () => {
    const fingerprint = fingerprintResponsesTransport(client, model);
    assert.notEqual(fingerprintResponsesTransport(client, 'deployment-b'), fingerprint);
    for (const changed of [
      { ...client, baseURL: 'https://other.example/v1' },
      { ...client, organization: 'organization-b' },
      { ...client, project: 'project-b' },
    ]) {
      assert.notEqual(fingerprintResponsesTransport(changed, model), fingerprint);
    }
  });

  it('rejects credentials and unstable query or fragment routing', () => {
    for (const baseURL of [
      'https://user:password@provider.example/v1',
      'https://provider.example/v1?deployment=a',
      'https://provider.example/v1#route',
      'file:///v1',
    ]) {
      assert.throws(() => fingerprintResponsesTransport({ ...client, baseURL }, model), RunContextManagementError);
    }
  });
});
