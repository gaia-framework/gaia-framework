import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it as test } from 'mocha';
import OpenAI from 'openai';
import { installWebAcceptanceFetch } from '../../acceptance/web/support/transport/WebAcceptanceFetch.ts';
import { fixtureEnvironment } from '../../acceptance/web/support/runtime/WebBackendFixture.ts';

const verifier = { model: 'openai/gpt-6.1-sol', maxTokens: 8192, reasoningEffort: 'high' };
const control = 'GAIA_WEB_QUALITY_AUDIT_VERIFIER';
const environmentKeys = [control, 'GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS',
  'GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT', 'GAIA_WEB_QUALITY_REASONING_EFFORT', 'GAIA_WEB_ACCEPTANCE_CEILING_CENTS'];
const auditBody = () => ({ model: 'gpt-6.1-sol', max_output_tokens: 8192, reasoning: { effort: 'high' },
  text: { format: { type: 'json_schema', name: 'web_answer_audit', strict: true,
    schema: { type: 'object', properties: {}, additionalProperties: false, required: [] } } }, tools: [], input: 'Generated audit fixture.' });

async function withAdmission(enabled: boolean, run: (fixture: {
  directory: string; attempts: object[]; send: (body: object) => Promise<Response>;
}) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-audit-'));
  const previousFetch = globalThis.fetch;
  const previousEnvironment = environmentKeys.map(key => process.env[key]);
  const attempts: object[] = [];

  try {
    for (const key of environmentKeys) delete process.env[key];

    if (enabled) process.env[control] = JSON.stringify(verifier);

    globalThis.fetch = async input => {
      assert(input instanceof Request);

      const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

      assert.equal(ledger.reservations.length, attempts.length + 1, 'Reserve before the only native dispatch');
      attempts.push(JSON.parse(await input.text()));

      return Response.json({ id: 'response', object: 'response', status: 'completed', output: [] });
    };
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');
    await run({ directory, attempts, send: body => fetch('https://api.openai.com/v1/responses', {
        method: 'POST', body: JSON.stringify(body),
      }) });
  } finally {
    globalThis.fetch = previousFetch;

    for (const [index, key] of environmentKeys.entries()) {
      if (previousEnvironment[index] === undefined) delete process.env[key];
      else process.env[key] = previousEnvironment[index];
    }

    assert(resolve(directory).startsWith(resolve(join(tmpdir(), 'gaia-web-audit-'))));
    await rm(directory, { recursive: true, force: true });
  }
}

test('audit-only Sol admission requires explicit opt-in before any reservation or dispatch', async () => {
  await withAdmission(false, async ({ directory, attempts, send }) => {
    await assert.rejects(send(auditBody()));
    assert.equal(attempts.length, 0);
    assert.deepEqual(await readdir(directory), []);
  });
});

test('native OpenAI SDK audit dispatch uses exact isolated settings and reserves fifty cents once', async () => {
  await withAdmission(true, async ({ directory, attempts, send }) => {
    const client = new OpenAI({ apiKey: 'SYNTHETIC_OFFLINE_FIXTURE', maxRetries: 0 });

    await client.responses.create(auditBody() as OpenAI.Responses.ResponseCreateParamsNonStreaming);

    assert.equal(attempts.length, 1);
    assert.deepEqual(attempts[0], auditBody());

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.deepEqual(ledger.reservations.map((row: { cents: number }) => row.cents), [50]);
    await send({ ...auditBody(), service_tier: 'default', prompt_cache_key: 'ordinary-cache-key' });

    assert.equal(attempts.length, 2);
    // Ordinary Mini remains independently admitted at its unchanged original limit.
    await send({ model: 'gpt-5.4-mini', max_output_tokens: 1024 });

    assert.equal(attempts.length, 3);
    await assert.rejects(send({ model: 'gpt-5.4-mini', max_output_tokens: 8192 }));
    assert.equal(attempts.length, 3);
  });
});

test('audit opt-in never admits wrong phases, models, tools, effort, samplers or token settings', async () => {
  await withAdmission(true, async ({ directory, attempts, send }) => {
    const base = auditBody();

    for (const body of [{ ...base, text: undefined },
    { ...base, text: { format: { ...base.text.format, name: 'web_answer_review' } } },
    { ...base, model: 'gpt-5.4-mini' }, { ...base, max_output_tokens: 4096 },
    { ...base, max_output_tokens: 8193 }, { ...base, reasoning: { effort: 'low' } },
    { ...base, reasoning: undefined }, { ...base, tools: [{ type: 'function', name: 'web_search' }] },
    { ...base, temperature: 0.2 }, { ...base, top_p: 0.9 },
    { ...base, service_tier: 'priority' }, { ...base, service_tier: 'auto' },
    { ...base, prompt_cache_retention: '24h' }, { ...base, cache_control: { type: 'ephemeral' } },
    { ...base, input: [{ role: 'user', content: [{ type: 'input_text', text: 'Generated', cache_control: { type: 'ephemeral' } }] }] },
    { ...base, input: [{ type: 'input_image', image_url: 'https://example.org/image' }] },
    { ...base, input: 'x'.repeat(200_000) }]) {
      await assert.rejects(send(body));
    }

    assert.equal(attempts.length, 0);
    assert.deepEqual(await readdir(directory), []);
  });
});

test('the isolated worker receives only validated explicit audit configuration', async () => {
  const previous = process.env[control];
  const inherited = process.env.GAIA_CONFIG_tools_web_auditVerifier;
  const build = () => fixtureEnvironment('', 'fixture-root', 'fixture-directory',
    'http://127.0.0.1:43210', 'http://127.0.0.1:43210', 'fixture-ledger', { offline: true });

  try {
    delete process.env[control];
    process.env.GAIA_CONFIG_tools_web_auditVerifier = JSON.stringify({ model: 'forged/model' });

    assert.equal(build().GAIA_CONFIG_tools_web_auditVerifier, undefined);
    process.env[control] = JSON.stringify(verifier);

    const env = build();

    assert.deepEqual(JSON.parse(env.GAIA_CONFIG_tools_web_auditVerifier), verifier);
    assert.deepEqual(JSON.parse(env[control]), verifier);
    assert.equal(env.DEFAULT_MODEL, 'openai/gpt-5.4-mini');
    process.env[control] = JSON.stringify({ ...verifier, extra: true });

    assert.throws(build);

    const isolated = fixtureEnvironment('', 'fixture-root', 'fixture-directory',
      'http://127.0.0.1:43210', 'http://127.0.0.1:43210', 'fixture-ledger', { offline: true, environment: {} });

    assert.equal(isolated[control], undefined, 'An explicit offline environment never parses ambient audit controls');
    assert.equal(isolated.GAIA_CONFIG_tools_web_auditVerifier, undefined);
    assert.equal(isolated.OPENAI_API_KEY, 'fixture-unused');
  } finally {
    if (previous === undefined) delete process.env[control]; else process.env[control] = previous;
    if (inherited === undefined) delete process.env.GAIA_CONFIG_tools_web_auditVerifier;
    else process.env.GAIA_CONFIG_tools_web_auditVerifier = inherited;
  }
});
