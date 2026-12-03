import assert from 'node:assert/strict';
import OpenAI from 'openai';
import { createResponsesExecutionBinding, fingerprintResponsesTransport } from '../../../src/core/infrastructure/ai/llm/context/OpenAIResponsesTransportIdentity.js';

describe('Responses transport identity', () => {
  const options = { apiKey: 'unit-key', baseURL: 'https://example.services.ai.azure.com/openai/v1/', organization: 'organization-1', project: 'project-1' };
  const fingerprint = (overrides: Partial<typeof options> = {}, model = 'deployment-1') => fingerprintResponsesTransport(new OpenAI({ ...options, ...overrides }), model);

  it('normalizes the endpoint and permits credential rotation', () => {
    assert.equal(fingerprint({ baseURL: 'https://EXAMPLE.services.ai.azure.com:443/openai/v1' }), fingerprint());
    assert.equal(fingerprint({ apiKey: 'rotated-key' }), fingerprint());
    assert.match(fingerprint(), /^[a-f0-9]{64}$/);
  });

  it('binds the endpoint path, actual deployment, explicit organization and project', () => {
    for (const change of [
      { baseURL: 'https://api.openai.com/v1/' },
      { baseURL: 'https://example.services.ai.azure.com/different-project/openai/v1/' },
      { organization: 'organization-2' }, { project: 'project-2' },
    ]) assert.notEqual(fingerprint(change), fingerprint());
    assert.notEqual(fingerprint({}, 'deployment-2'), fingerprint());
  });

  it('fails closed for credential-bearing or query-dependent endpoints and missing identities', () => {
    for (const baseURL of ['https://user:secret@example.test/v1', 'https://example.test/v1?api-key=secret', 'https://example.test/v1#fragment']) {
      assert.throws(() => fingerprint({ baseURL }), /unsupported/);
    }
    assert.throws(() => createResponsesExecutionBinding('azure/team-sol'), /unsupported/);
    assert.deepEqual(createResponsesExecutionBinding('azure/team-sol', fingerprint()), {
      provider: 'openai_responses', model: 'azure/team-sol', codecVersion: 2, transportIdentity: fingerprint(),
    });
  });
});
