import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as yaml from 'js-yaml';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { captureRunExecutionSettings } from './CaptureRunExecutionSettings.js';
import type { RunExecutionPolicy } from './ResolveRunExecutionSettings.js';

describe('Captured task duration compatibility', () => {
  function config(policy: RunExecutionPolicy) {
    const result = sinon.createStubInstance(ConfigService);

    result.getOptional.withArgs('ai.llm.options.execution').returns(policy);
    result.getOptional.withArgs('runs.subagents.maxTaskDurationMs').returns(15000);
    result.getOptionalString.withArgs('toolApprovals.providerContinuationEncryptionKey').returns('a'.repeat(64));

    return result;
  }
  const loaded = yaml.load(readFileSync(new URL('../../../../../../../apps/backend/config.yaml', import.meta.url), 'utf8')) as {
    ai: { llm: { options: { execution: RunExecutionPolicy } } };
  };

  it('captures an explicitly configured legacy duration with the actual unlimited YAML default', () => {
    const policy = loaded.ai.llm.options.execution;

    assert.equal(policy.maxDurationMs, null);
    const captured = captureRunExecutionSettings(undefined, config(policy), 1000);

    assert.equal(captured.maxDurationMs, 15000);
    assert.equal(captured.deadlineAt, new Date(16000).toISOString());
    assert.equal(captured.budget?.deadlineAt, null, 'Only the captured execution deadline governs new tasks');
  });
  it('preserves a deliberate explicit request override and a finite unified operator default', () => {
    assert.equal(captureRunExecutionSettings({ maxDurationMs: null }, config({ maxDurationMs: null }), 1000).maxDurationMs, null);
    assert.equal(captureRunExecutionSettings(undefined, config({ maxDurationMs: 9000 }), 1000).maxDurationMs, 9000);
  });
  it('keeps mandatory ceilings authoritative over an explicit unlimited request', () => {
    assert.throws(() => captureRunExecutionSettings({ maxDurationMs: null }, config({ maximumDurationMs: 10000 }), 1000), /exceeds backend policy/);
  });
});
