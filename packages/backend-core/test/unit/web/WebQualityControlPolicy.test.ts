import assert from 'node:assert/strict';
import { it as test } from 'mocha';
import { readWebQualityControls, resolveWebQualityModel, webQualityControlSettings, webQualityEventsTimeout } from '../../acceptance/web/support/quality/WebQualityControlPolicy.ts';

test('absent control environment preserves every baseline model and provider reasoning default', () => {
  const controls = readWebQualityControls({});

  assert.deepEqual(controls, { modelOverrides: {}, maxTokens: 1024, runTimeoutMs: 120000, controlReasoningEffort: null,
    openaiReasoningEffort: 'none', comparativeControl: false });
  assert.equal(resolveWebQualityModel(undefined, controls), 'openai/gpt-5.4-mini');
  assert.equal(resolveWebQualityModel('anthropic/claude-haiku-4-5-20251001', controls), 'anthropic/claude-haiku-4-5-20251001');
  assert.equal(resolveWebQualityModel('google/gemini-3.1-flash-lite', controls), 'google/gemini-3.1-flash-lite');
  assert.deepEqual(webQualityControlSettings('openai/gpt-5.4-mini', controls), { maxTokens: 1024, reasoningEffort: 'none' });
  assert.deepEqual(webQualityControlSettings('anthropic/claude-haiku-4-5-20251001', controls), { maxTokens: 1024, reasoningEffort: 'minimal' });
  assert.deepEqual(webQualityControlSettings('google/gemini-3.1-flash-lite', controls), { maxTokens: 1024, reasoningEffort: 'minimal' });
});

test('an explicit audit verifier is recorded separately without changing any caller profile', () => {
  const auditVerifier = { model: 'openai/gpt-6.1-sol', maxTokens: 8192, reasoningEffort: 'high' };
  const controls = readWebQualityControls({ GAIA_WEB_QUALITY_AUDIT_VERIFIER: JSON.stringify(auditVerifier) });

  assert.deepEqual(controls.auditVerifier, auditVerifier);
  assert.equal(controls.comparativeControl, true);

  for (const model of ['openai/gpt-5.4-mini', 'anthropic/claude-haiku-4-5-20251001', 'google/gemini-3.1-flash-lite']) {
    assert.equal(resolveWebQualityModel(model, controls), model);
    assert.deepEqual(webQualityControlSettings(model, controls), webQualityControlSettings(model, readWebQualityControls({})));
  }

  assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_MAX_TOKENS: '8192',
    GAIA_WEB_QUALITY_AUDIT_VERIFIER: JSON.stringify(auditVerifier) }), /4096/);
});

test('audit verifier control rejects missing, extra, coerced and unapproved settings', () => {
  const valid = { model: 'openai/gpt-6.1-sol', maxTokens: 8192, reasoningEffort: 'high' };

  for (const value of ['invalid', 'null', '[]', '42', '{}',
    ...[{ ...valid, extra: true }, { ...valid, model: 'openai/gpt-5.4-mini' }, { ...valid, maxTokens: '8192' },
    { ...valid, maxTokens: 8193 }, { ...valid, maxTokens: 511 }, { ...valid, maxTokens: 512.5 },
    { model: valid.model, maxTokens: valid.maxTokens }, { ...valid, reasoningEffort: 'none' },
    { ...valid, reasoningEffort: ['high'] }].map(value => JSON.stringify(value))]) {
    assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_AUDIT_VERIFIER: value }));
  }

  for (const maxTokens of [512, 1024, 4096, 8192]) {
    for (const reasoningEffort of ['low', 'medium', 'high']) {
      const verifier = { ...valid, maxTokens, reasoningEffort };

      assert.deepEqual(readWebQualityControls({ GAIA_WEB_QUALITY_AUDIT_VERIFIER: JSON.stringify(verifier) }).auditVerifier, verifier);
    }
  }
});

test('explicit model overrides stay within each provider and resolve default OpenAI scenarios', () => {
  const controls = readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: JSON.stringify({
      anthropic: 'anthropic/claude-sonnet-5', google: 'google/gemini-4-carbon', openai: 'openai/gpt-5.4-mini',
    }) });

  assert.equal(controls.comparativeControl, true);
  assert.equal(resolveWebQualityModel('anthropic/baseline-model', controls), 'anthropic/claude-sonnet-5');
  assert.equal(resolveWebQualityModel('google/baseline-model', controls), 'google/gemini-4-carbon');
  assert.equal(resolveWebQualityModel(undefined, controls), 'openai/gpt-5.4-mini');
  assert.equal(resolveWebQualityModel('openai/other-baseline', controls), 'openai/gpt-5.4-mini');
});

test('partial provider overrides preserve unrelated baseline selections', () => {
  const controls = readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: '{"anthropic":"anthropic/claude-sonnet-5"}' });

  assert.equal(resolveWebQualityModel('google/baseline', controls), 'google/baseline');
  assert.equal(resolveWebQualityModel(undefined, controls), 'openai/gpt-5.4-mini');
});

test('explicit Haiku 5.5 controls preserve provider identity, baseline defaults and bounded token settings', () => {
  for (const maxTokens of [512, 1024, 4096]) {
    const controls = readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: '{"anthropic":"anthropic/claude-haiku-5-5"}',
      GAIA_WEB_QUALITY_MAX_TOKENS: String(maxTokens), GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: 'low' });

    assert.equal(resolveWebQualityModel('anthropic/claude-haiku-4-5-20251001', controls), 'anthropic/claude-haiku-5-5');
    assert.equal(resolveWebQualityModel('google/gemini-3.1-flash-lite', controls), 'google/gemini-3.1-flash-lite');
    assert.equal(resolveWebQualityModel(undefined, controls), 'openai/gpt-5.4-mini');
    assert.deepEqual(webQualityControlSettings('anthropic/claude-haiku-5-5', controls), { maxTokens, reasoningEffort: 'low' });
    assert.equal(controls.comparativeControl, true);
  }

  assert.equal(resolveWebQualityModel('anthropic/claude-haiku-4-5-20251001', readWebQualityControls({})), 'anthropic/claude-haiku-4-5-20251001');
  assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: '{"google":"anthropic/claude-haiku-5-5"}' }), /provider prefix/);
});

test('only an explicitly selected actual Haiku 5.5 model admits higher bounded token controls', () => {
  const override = '{"anthropic":"anthropic/claude-haiku-5-5","google":"google/gemini-4-carbon","openai":"openai/gpt-6.1-sol"}';

  for (const maxTokens of [4097, 8192, 16384]) {
    const controls = readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: override,
      GAIA_WEB_QUALITY_MAX_TOKENS: String(maxTokens), GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: 'medium' });

    assert.deepEqual(webQualityControlSettings('anthropic/claude-haiku-5-5', controls), { maxTokens, reasoningEffort: 'medium' });

    for (const model of ['anthropic/claude-haiku-4-5-20251001', 'anthropic/claude-sonnet-5', 'openai/gpt-5.4-mini',
      'openai/gpt-6.1-sol', 'google/gemini-3.1-flash-lite', 'google/gemini-4-carbon']) {
      assert.throws(() => webQualityControlSettings(model, controls), /4096.*Haiku 5.5/);
    }
  }

  for (const value of ['16385', '16384.0', '1.6384e4', '016384', 'Infinity', 'NaN', '']) {
    assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: override,
      GAIA_WEB_QUALITY_MAX_TOKENS: value, GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: 'medium' }), /token/);
  }

  for (const modelOverrides of [undefined, '{"anthropic":"anthropic/claude-haiku-4-5-20251001"}', '{"anthropic":"anthropic/claude-sonnet-5"}']) {
    assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: modelOverrides, GAIA_WEB_QUALITY_MAX_TOKENS: '16384' }), /4096/);
  }
});

test('the explicitly approved Sol control preserves unrelated providers and defaults', () => {
  const controls = readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: '{"openai":"openai/gpt-6.1-sol"}',
    GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: 'low' });

  assert.equal(resolveWebQualityModel(undefined, controls), 'openai/gpt-6.1-sol');
  assert.equal(resolveWebQualityModel('google/gemini-3.1-flash-lite', controls), 'google/gemini-3.1-flash-lite');
  assert.equal(resolveWebQualityModel(undefined, readWebQualityControls({})), 'openai/gpt-5.4-mini');
});

test('Sol selection rejects absent or explicit none reasoning without silently changing settings', () => {
  for (const reasoning of [undefined, 'none']) {
    assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: '{"openai":"openai/gpt-6.1-sol"}',
      ...(reasoning === undefined ? {} : { GAIA_WEB_QUALITY_REASONING_EFFORT: reasoning }) }), /Sol.*explicit.*reasoning/);
  }
});

test('Sol selection preserves explicit comparative low, medium, high and legacy low reasoning', () => {
  const override = { GAIA_WEB_QUALITY_MODEL_OVERRIDES: '{"openai":"openai/gpt-6.1-sol"}' };

  for (const reasoning of ['low', 'medium', 'high']) {
    const controls = readWebQualityControls({ ...override, GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: reasoning });

    assert.equal(webQualityControlSettings('openai/gpt-6.1-sol', controls).reasoningEffort, reasoning);
  }

  const controls = readWebQualityControls({ ...override, GAIA_WEB_QUALITY_REASONING_EFFORT: 'low' });

  assert.equal(webQualityControlSettings('openai/gpt-6.1-sol', controls).reasoningEffort, 'low');
  assert.equal(webQualityControlSettings('google/gemini-3.1-flash-lite', controls).reasoningEffort, 'minimal');
});

for (const value of ['not-json', 'null', '[]', '"openai/model"', '42', '{"unknown":"openai/model"}',
  '{"anthropic":"google/model"}', '{"google":"openai/model"}', '{"openai":"anthropic/model"}',
  '{"openai":""}', '{"openai":"   "}', '{"openai":12}', '{"openai":"openai/"}',
  '{"__proto__":"openai/model"}', '{"anthropic":"anthropic/claude-opus-5"}',
  '{"google":"google/gemini-4-carbon-preview"}', '{"openai":"openai/gpt-5.4"}',
  JSON.stringify({ openai: `openai/${'x'.repeat(200)}` })]) {
  test(`model control rejects malformed or unauthorized provider map ${value.slice(0, 55)}`, () => {
    assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_MODEL_OVERRIDES: value }));
  });
}

test('explicit token limits are bounded independently from provider defaults', () => {
  for (const maxTokens of [512, 1024, 4096]) {
    const controls = readWebQualityControls({ GAIA_WEB_QUALITY_MAX_TOKENS: String(maxTokens) });

    assert.equal(controls.maxTokens, maxTokens);
    assert.equal(controls.comparativeControl, true);
    assert.equal(webQualityControlSettings('google/model', controls).maxTokens, maxTokens);
  }
});

test('explicit bounded Run wait controls are recorded without changing models or provider settings', () => {
  for (const timeout of [120000, 180000, 300000, 600000]) {
    const controls = readWebQualityControls({ GAIA_WEB_QUALITY_RUN_TIMEOUT_MS: String(timeout) });

    assert.equal(controls.runTimeoutMs, timeout);
    assert.equal(controls.comparativeControl, true);
    assert.equal(resolveWebQualityModel(undefined, controls), 'openai/gpt-5.4-mini');
    assert.deepEqual(webQualityControlSettings('openai/gpt-5.4-mini', controls), { maxTokens: 1024, reasoningEffort: 'none' });
  }
});

test('quality SSE waits preserve the existing drain margin and reject values outside the finite profile bounds', () => {
  for (const runTimeoutMs of [120_000, 300_000, 600_000]) {
    assert.equal(webQualityEventsTimeout(runTimeoutMs + 30_000), runTimeoutMs + 30_000);
  }

  for (const value of [0, 149_999, 630_001, 630_000.5, Number.NaN, Number.POSITIVE_INFINITY, '630000']) {
    assert.throws(() => webQualityEventsTimeout(value as number), /Invalid acceptance SSE wait/);
  }
});

for (const value of ['', '0', '119999', '600001', '-120000', '120000.5', '120000.0', '1.2e5', '0120000', 'Infinity', 'NaN', 'timeout']) {
  test(`Run wait control rejects ${JSON.stringify(value)}`, () => {
    assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_RUN_TIMEOUT_MS: value }), /Run timeout.*120000.*600000/);
  });
}

for (const value of ['', '0', '511', '4097', '-1024', '1024.5', 'Infinity', 'NaN', 'tokens']) {
  test(`token control rejects ${JSON.stringify(value)}`, () => {
    assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_MAX_TOKENS: value }));
  });
}

test('explicit low reasoning applies to all selected providers and is recorded separately', () => {
  const controls = readWebQualityControls({ GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: 'low', GAIA_WEB_QUALITY_MAX_TOKENS: '4096' });

  assert.equal(controls.controlReasoningEffort, 'low');
  assert.equal(controls.openaiReasoningEffort, 'none');
  assert.equal(controls.comparativeControl, true);

  for (const model of ['openai/model', 'anthropic/model', 'google/model']) {
    assert.deepEqual(webQualityControlSettings(model, controls), { maxTokens: 4096, reasoningEffort: 'low' });
  }
});

test('legacy reasoning remains OpenAI-only when comparative reasoning is absent', () => {
  const controls = readWebQualityControls({ GAIA_WEB_QUALITY_REASONING_EFFORT: 'low' });

  assert.equal(controls.comparativeControl, false);
  assert.equal(webQualityControlSettings('openai/model', controls).reasoningEffort, 'low');
  assert.equal(webQualityControlSettings('anthropic/model', controls).reasoningEffort, 'minimal');
  assert.equal(webQualityControlSettings('google/model', controls).reasoningEffort, 'minimal');
});

for (const effort of ['medium', 'high'] as const) {
  test(`explicit ${effort} reasoning is a recorded comparative control without changing baseline defaults`, () => {
    const controls = readWebQualityControls({ GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: effort });

    assert.equal(controls.controlReasoningEffort, effort);
    assert.equal(controls.comparativeControl, true);

    for (const model of ['openai/model', 'anthropic/model', 'google/model']) {
      assert.deepEqual(webQualityControlSettings(model, controls), { maxTokens: 1024, reasoningEffort: effort });
    }

    assert.equal(readWebQualityControls({}).controlReasoningEffort, null);
  });
}

for (const value of ['', 'none', 'minimal', 'LOW']) {
  test(`comparative reasoning rejects ${JSON.stringify(value)}`, () => {
    assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: value }));
  });
}

test('legacy reasoning rejects unsupported values even when an explicit control is present', () => {
  assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_REASONING_EFFORT: 'high' }));
  assert.throws(() => readWebQualityControls({ GAIA_WEB_QUALITY_REASONING_EFFORT: 'high', GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT: 'low' }));
});
