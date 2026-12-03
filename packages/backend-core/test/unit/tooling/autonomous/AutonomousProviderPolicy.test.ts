import assert from 'node:assert/strict';
import { autonomousEnvelopeBytes, autonomousProviderPolicy, autonomousRequestDestination, autonomousVendorOrigin, autonomousVendorRequest } from '../../../acceptance/runs/AutonomousProviderPolicy.ts';
import { CONTEXT_SUMMARY_INSTRUCTIONS } from '../../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js';

describe('Autonomous provider policies', () => {
  it('selects only the intended built-in model and credential family', () => {
    assert.equal(autonomousProviderPolicy().modelRoute, 'azure/gpt-6.1-sol');
    assert.equal(autonomousProviderPolicy('openai').keyEnvironment, 'OPENAI_API_KEY');
    assert.equal(autonomousProviderPolicy('google').modelRoute, 'google/gemini-3.5-flash');
    assert.equal(autonomousProviderPolicy('google').reasoningEffort, 'minimal');
    assert.equal(autonomousProviderPolicy('anthropic').modelRoute, 'anthropic/claude-sonnet-4-6');
    assert.equal(autonomousProviderPolicy('anthropic').keyEnvironment, 'ANTHROPIC_API_KEY');
    assert.throws(() => autonomousProviderPolicy('other'));
  });

  it('restricts requests to exact selected backend, provider and artifact origins', () => {
    const local = 'http://127.0.0.1:23000';
    const vendor = 'https://api.anthropic.com';
    const artifact = 'http://127.0.0.1:10000';
    const destination = (url: string) => autonomousRequestDestination(new URL(url), local, vendor, [artifact]);

    assert.equal(destination(`${local}/api/v1/runs`), 'local');
    assert.equal(destination(`${vendor}/v1/messages`), 'vendor');
    assert.equal(destination(`${artifact}/devstoreaccount1/container/blob`), 'artifact');
    assert.throws(() => destination('http://127.0.0.1:10001/blob'));
    assert.throws(() => destination('https://api.anthropic.com.example.test/v1/messages'));
    assert.throws(() => destination('https://unowned.blob.core.windows.net/blob'));
    assert.equal(autonomousVendorOrigin(autonomousProviderPolicy('google'), 'https://generativelanguage.googleapis.com'),
      'https://generativelanguage.googleapis.com');
    assert.throws(() => autonomousVendorOrigin(autonomousProviderPolicy('google'), 'https://example.test'));
  });

  it('classifies native and portable summaries separately from normal generation boundaries', () => {
    const google = autonomousProviderPolicy('google');
    const anthropic = autonomousProviderPolicy('anthropic');
    assert.deepEqual(autonomousVendorRequest(google, new URL(`${google.origin}/v1beta/models/gemini-3.5-flash:countTokens`), '{}'), { kind: 'count' });
    assert.deepEqual(autonomousVendorRequest(anthropic, new URL(`${anthropic.origin}/v1/messages/count_tokens`), '{}'), { kind: 'count' });
    assert.deepEqual(autonomousVendorRequest(autonomousProviderPolicy('openai'), new URL('https://api.openai.com/v1/responses/compact'), '{}'),
      { kind: 'summary' });
    assert.deepEqual(autonomousVendorRequest(google, new URL(`${google.origin}/v1beta/models/gemini-3.5-flash:generateContent`), JSON.stringify({
      systemInstruction: { parts: [{ text: CONTEXT_SUMMARY_INSTRUCTIONS }] }, generationConfig: { maxOutputTokens: 32_768 },
    })), { kind: 'summary', maxOutputTokens: 32_768 });
    assert.deepEqual(autonomousVendorRequest(anthropic, new URL(`${anthropic.origin}/v1/messages`), JSON.stringify({
      system: [{ type: 'text', text: CONTEXT_SUMMARY_INSTRUCTIONS }], max_tokens: 16_384, stream: true,
    })), { kind: 'summary', maxOutputTokens: 16_384 });
    assert.deepEqual(autonomousVendorRequest(google, new URL(`${google.origin}/v1beta/models/gemini-3.5-flash:streamGenerateContent`), JSON.stringify({
      contents: [{ parts: [{ text: CONTEXT_SUMMARY_INSTRUCTIONS }] }], generationConfig: { maxOutputTokens: 4096 },
    })), { kind: 'generation', maxOutputTokens: 4096 });
  });

  it('rejects missing or excessive wire output ceilings and unexpected provider operations', () => {
    const policy = autonomousProviderPolicy('anthropic');
    const url = new URL(`${policy.origin}/v1/messages`);
    for (const max_tokens of [undefined, 0, -1, 1.5, 4097]) {
      assert.throws(() => autonomousVendorRequest(policy, url, JSON.stringify({ max_tokens })));
    }
    assert.throws(() => autonomousVendorRequest(policy, url, JSON.stringify({ system: CONTEXT_SUMMARY_INSTRUCTIONS, max_tokens: 65_537 })));
    assert.throws(() => autonomousVendorRequest(policy, new URL(`${policy.origin}/v1/other`), '{}'));
  });

  it('measures the full fixed envelope separately from synthetic input for offline sizing', () => {
    const fixed = { model: 'models/gemini-test', systemInstruction: { parts: [{ text: 'Keep the task' }] }, tools: [{ functionDeclarations: [] }] };
    const body = JSON.stringify({ generateContentRequest: { ...fixed, contents: [{ role: 'user', parts: [{ text: 'café' }] }] } });

    assert.deepEqual(autonomousEnvelopeBytes(body), {
      requestBytes: Buffer.byteLength(body, 'utf8'), fixedEnvelopeBytes: Buffer.byteLength(JSON.stringify(fixed), 'utf8'),
    });
  });
});
