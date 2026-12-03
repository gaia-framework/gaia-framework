import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { denseRetentionFacts, denseRetentionHistory } from './DensePortableRetentionScenario.ts';
import type { PortableWindowDriver, PortableWindowProvider } from './PortableModelWindowProviders.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function portableControlSourceFile(root: string, provider: PortableWindowProvider, attempt: string): string {
  assert(UUID.test(attempt), 'Control source must be one lowercase UUID');
  return join(root, `${provider}-${attempt}`, 'evidence.json');
}

export function reconstructPortableControl(driver: Pick<PortableWindowDriver, 'model' | 'window' | 'entries'>,
  provider: PortableWindowProvider, attempt: string, value: unknown) {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  const evidence = value as Record<string, unknown>;
  assert.equal(evidence.attemptId, attempt);
  assert.equal(evidence.originalTaskSeed, attempt);
  assert.equal(evidence.provider, provider);
  assert.equal(evidence.model, driver.model);
  assert.equal(evidence.modelWindowTokens, driver.window);
  assert(typeof evidence.originalHistorySha256 === 'string' && /^[a-f0-9]{64}$/.test(evidence.originalHistorySha256));
  assert(Array.isArray(evidence.calibration));
  const calibrated = evidence.calibration.find((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false;
    const row = entry as Record<string, unknown>;
    return row.window === driver.window && typeof row.actualInputTokens === 'number' && typeof row.triggerTokens === 'number'
      && row.actualInputTokens >= row.triggerTokens;
  }) as Record<string, unknown> | undefined;
  assert(calibrated && Number.isSafeInteger(calibrated.pages) && Number(calibrated.pages) >= 2 && Number(calibrated.pages) <= 2000);
  const facts = denseRetentionFacts(attempt);
  const items = driver.entries(denseRetentionHistory(facts, Number(calibrated.pages)));
  const sha256 = createHash('sha256').update(JSON.stringify(items)).digest('hex');
  assert.equal(sha256, evidence.originalHistorySha256, 'Control must reconstruct the exact original uncompressed provider window');
  return { facts, items, originalHistorySha256: sha256, pages: calibrated.pages,
    originalInputTokens: calibrated.actualInputTokens, sourceAttemptId: attempt };
}
