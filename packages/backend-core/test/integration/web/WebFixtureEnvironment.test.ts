import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { it as test } from 'mocha';
import { fixtureEnvironment, readFixtureRuntimeSettings, readWebFixtureStartupTimeout, startWebBackendFixture } from '../../acceptance/web/support/runtime/WebBackendFixture.ts';

test('fixture startup defaults to 180 seconds and accepts only explicit bounded millisecond waits', () => {
  assert.equal(readWebFixtureStartupTimeout({}), 180_000);

  for (const value of ['180000', '300000', '600000']) {
    assert.equal(readWebFixtureStartupTimeout({ GAIA_WEB_ACCEPTANCE_STARTUP_TIMEOUT_MS: value }), Number(value));
  }

  for (const value of ['', '0', '179999', '600001', '-180000', '180000.0', '1.8e5', '0180000', ' 180000', '180000 ', 'NaN', 'Infinity']) {
    assert.throws(() => readWebFixtureStartupTimeout({ GAIA_WEB_ACCEPTANCE_STARTUP_TIMEOUT_MS: value }), /Invalid web acceptance startup timeout/);
  }
});

test('an invalid explicit fixture startup wait is rejected before live opt-in, credentials or spawning', async () => {
  const previousTimeout = process.env.GAIA_WEB_ACCEPTANCE_STARTUP_TIMEOUT_MS;
  const previousLive = process.env.GAIA_WEB_LIVE_ACCEPTANCE;

  try {
    delete process.env.GAIA_WEB_LIVE_ACCEPTANCE;
    process.env.GAIA_WEB_ACCEPTANCE_STARTUP_TIMEOUT_MS = '600001';

    await assert.rejects(startWebBackendFixture(), /Invalid web acceptance startup timeout/);
  } finally {
    if (previousTimeout === undefined) delete process.env.GAIA_WEB_ACCEPTANCE_STARTUP_TIMEOUT_MS;
    else process.env.GAIA_WEB_ACCEPTANCE_STARTUP_TIMEOUT_MS = previousTimeout;
    if (previousLive === undefined) delete process.env.GAIA_WEB_LIVE_ACCEPTANCE;
    else process.env.GAIA_WEB_LIVE_ACCEPTANCE = previousLive;
  }
});

test('web acceptance inherits application tool-loop configuration instead of imposing a smoke-only limit', async () => {
  const template = await readFile(new URL('../../../../../apps/backend/config.yaml', import.meta.url), 'utf8');
  const environment = fixtureEnvironment(template, 'fixture-root', 'fixture-directory',
    'http://127.0.0.1:43210', 'http://127.0.0.1:43210', 'fixture-ledger', { offline: true });

  assert.equal(Object.hasOwn(environment, 'GAIA_MAX_TOOL_CALL_ITERATIONS'), false);
  assert.equal(Object.hasOwn(environment, 'GAIA_CONFIG_tools_web_maxProviderCalls'), false);
  assert.equal(Object.hasOwn(environment, 'GAIA_CONFIG_tools_web_maxEstimatedCostUsd'), false);
});

test('acceptance records the actual configured allowance reported by its isolated worker', () => {
  for (const maxToolCallIterations of [5, 10, 100]) {
    for (const limits of [{ maxWebProviderCalls: null, maxWebEstimatedCostUsd: null },
    { maxWebProviderCalls: 6, maxWebEstimatedCostUsd: 0.3 },
    { maxWebProviderCalls: 0, maxWebEstimatedCostUsd: 0 }]) {
      const runtimeSettings = { maxToolCallIterations, ...limits };

      assert.deepEqual(readFixtureRuntimeSettings({ type: 'ready', runtimeSettings }), runtimeSettings);
    }
  }

  for (const message of [null, {}, { type: 'ready' }, { type: 'wrong', runtimeSettings: { maxToolCallIterations: 100 } },
    ...[0, -1, 1.5, '100', Number.NaN].map(maxToolCallIterations => ({ type: 'ready', runtimeSettings: { maxToolCallIterations } }))]) {
    assert.throws(() => readFixtureRuntimeSettings(message));
  }
});

test('acceptance rejects missing or malformed web resource allowances instead of silently assuming them', () => {
  const valid = { maxToolCallIterations: 100, maxWebProviderCalls: null, maxWebEstimatedCostUsd: null };

  for (const limits of [{ maxWebProviderCalls: undefined }, { maxWebEstimatedCostUsd: undefined },
  ...[-1, 1.5, '6', Number.NaN, Number.POSITIVE_INFINITY].map(maxWebProviderCalls => ({ maxWebProviderCalls })),
  ...[-1, '0.3', Number.NaN, Number.POSITIVE_INFINITY].map(maxWebEstimatedCostUsd => ({ maxWebEstimatedCostUsd }))]) {
    assert.throws(() => readFixtureRuntimeSettings({ type: 'ready', runtimeSettings: { ...valid, ...limits } }));
  }
});

test('fixture forwards only explicitly supplied quality controls without copying unrelated environment', async () => {
  const names = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS',
    'GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT', 'GAIA_WEB_QUALITY_REASONING_EFFORT', 'GAIA_WEB_QUALITY_UNRELATED_SECRET'];
  const previous = names.map(name => process.env[name]);

  try {
    names.forEach(name => delete process.env[name]);

    const template = await readFile(new URL('../../../../../apps/backend/config.yaml', import.meta.url), 'utf8');
    const environment = () => fixtureEnvironment(template, 'fixture-root', 'fixture-directory',
      'http://127.0.0.1:43210', 'http://127.0.0.1:43210', 'fixture-ledger', { offline: true });
    const defaults = environment();

    names.forEach(name => assert.equal(Object.hasOwn(defaults, name), false));

    const values = ['{"anthropic":"anthropic/claude-sonnet-5","google":"google/gemini-4-carbon"}', '4096', 'low', 'none', 'private'];

    names.forEach((name, index) => { process.env[name] = values[index]; });

    const controlled = environment();

    names.slice(0, 4).forEach((name, index) => assert.equal(controlled[name], values[index]));

    assert.equal(Object.hasOwn(controlled, names[4]), false);
    assert.equal(controlled.OPENAI_API_KEY, 'fixture-unused');
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});
