import assert from 'node:assert/strict';
import { createGoogleGenAiClient, googleGenAiConnection } from './GoogleGenAiConnection.js';

describe('Google GenAI backend selection', () => {
  it('honors each GAIA route even when the SDK environment selects the opposite backend', () => {
    const original = process.env.GOOGLE_GENAI_USE_ENTERPRISE;

    try {
      process.env.GOOGLE_GENAI_USE_ENTERPRISE = 'true';

      assert.equal(createGoogleGenAiClient({ kind: 'developer', apiKey: 'test-key' }).vertexai, false);
      process.env.GOOGLE_GENAI_USE_ENTERPRISE = 'false';

      assert.equal(createGoogleGenAiClient({ kind: 'vertex', project: 'test-project', location: 'global' }).vertexai, true);
    } finally {
      if (original === undefined) delete process.env.GOOGLE_GENAI_USE_ENTERPRISE;
      else process.env.GOOGLE_GENAI_USE_ENTERPRISE = original;
    }
  });

  it('reads only the selected backend credentials and routing configuration', () => {
    const fields: Record<string, string> = { 'ai.vertex.project': 'test-project', 'ai.vertex.location': 'us-central1' };
    const config = { getOptionalString: (name: string) => {
      assert.ok(name.startsWith('ai.vertex.'));
      return fields[name];
    } };

    assert.deepEqual(googleGenAiConnection(config, 'vertex'), {
      kind: 'vertex', project: 'test-project', location: 'us-central1', stagingBucket: undefined,
    });
    assert.throws(() => googleGenAiConnection({ getOptionalString: () => undefined }, 'vertex'), /project and location/);
  });
});
