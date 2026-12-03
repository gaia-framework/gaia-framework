import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { portableControlSourceFile, reconstructPortableControl } from '../../../acceptance/runs/PortableModelWindowControl.ts';
import { denseRetentionFacts, denseRetentionHistory } from '../../../acceptance/runs/DensePortableRetentionScenario.ts';
import type { RetentionHistoryEntry } from '../../../acceptance/runs/ContextRetentionScenario.ts';

const attempt = 'db58600c-c62a-44ab-8e36-19bb467449a2';
const driver = { model: 'gemini-3.5-flash', window: 1_048_576,
  entries: (items: readonly RetentionHistoryEntry[]) => structuredClone([...items]) };

describe('Uncompacted portable model-window control', () => {
  it('limits source lookup to the static provider UUID evidence path', () => {
    assert.equal(portableControlSourceFile('/validation', 'google', attempt), join('/validation', `google-${attempt}`, 'evidence.json'));
    for (const value of ['../evidence', `${attempt}/../../other`, '', attempt.toUpperCase()]) {
      assert.throws(() => portableControlSourceFile('/validation', 'google', value));
    }
  });

  it('reconstructs exactly the first calibrated normal window and refuses changed history or provenance', () => {
    const facts = denseRetentionFacts(attempt);
    const items = driver.entries(denseRetentionHistory(facts, 5));
    const originalHistorySha256 = createHash('sha256').update(JSON.stringify(items)).digest('hex');
    const source = { attemptId: attempt, originalTaskSeed: attempt, provider: 'google', model: driver.model,
      modelWindowTokens: driver.window, originalHistorySha256, calibration: [
        { window: driver.window, actualInputTokens: 700_000, triggerTokens: 783_360, pages: 4 },
        { window: driver.window, actualInputTokens: 784_751, triggerTokens: 783_360, pages: 5 },
        { window: driver.window, actualInputTokens: 790_000, triggerTokens: 783_360, pages: 6 },
      ] };
    const restored = reconstructPortableControl(driver, 'google', attempt, source);
    assert.deepEqual(restored.items, items);
    assert.deepEqual(restored.facts, facts);
    assert.equal(restored.pages, 5);
    assert.equal(restored.originalInputTokens, 784_751);
    assert.throws(() => reconstructPortableControl(driver, 'google', attempt, { ...source, originalHistorySha256: '0'.repeat(64) }));
    assert.throws(() => reconstructPortableControl(driver, 'google', attempt, { ...source, provider: 'anthropic' }));
    assert.throws(() => reconstructPortableControl(driver, 'google', attempt, { ...source, originalTaskSeed: 'changed-seed' }));
  });
});
