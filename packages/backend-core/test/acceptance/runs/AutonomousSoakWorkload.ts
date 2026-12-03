import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MAXIMUM_SOAK_DURATION_MS } from './AutonomousSoakSettings.ts';

export const SOAK_DRIVER_PATH = '.qualification/ledger-soak.ts';
export const SOAK_PROGRESS_PATH = 'reports/soak-progress.json';
export const SOAK_RESULT_PATH = 'reports/soak-result.json';

/** A paced stream of distinct ledger cases, checked continuously against a closed-form oracle. */
export function createSoakWorkloadSource(durationMs: number, tickMs = 1000): string {
  assert(Number.isSafeInteger(durationMs) && durationMs > 0 && durationMs <= MAXIMUM_SOAK_DURATION_MS);
  assert(Number.isSafeInteger(tickMs) && tickMs > 0 && tickMs <= 5000);

  return String.raw`import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { summarize } from '../summary.ts';

const durationMs = ${durationMs};
const tickMs = ${tickMs};
const startedAt = Date.now();
const baseline = await readFile('fixtures/original-data.json');
const originalHash = createHash('sha256').update(baseline).digest('hex');
let digest = 'gaia-ledger-soak-v1';
let samples = 0;
let checkpoints = 0;
let lastCheckpoint = 0;

await mkdir('reports', { recursive: true });
await appendFile('.qualification/soak-starts.jsonl', JSON.stringify({ startedAt, pid: process.pid }) + '\n');

async function checkpoint(finished = false) {
  assert.equal(createHash('sha256').update(await readFile('fixtures/original-data.json')).digest('hex'), originalHash);
  const state = { startedAt, observedAt: Date.now(), elapsedMs: Date.now() - startedAt,
    samples, digest, checkpoints: ++checkpoints, originalHash, finished };
  await writeFile('reports/soak-progress.pending', JSON.stringify(state));
  await rename('reports/soak-progress.pending', 'reports/soak-progress.json');
  if (finished) await writeFile('reports/soak-result.json', JSON.stringify(state) + '\n');
  lastCheckpoint = Date.now();
}

do {
  for (let batch = 0; batch < 128; batch++) {
    const quantity = samples % 7 + 1;
    const price = samples % 97 + 3;
    const records = [
      { sku: 'alpha', quantity, unitPriceCents: price, kind: 'sale', status: 'settled' },
      { sku: 'alpha', quantity: 1, unitPriceCents: 5, kind: 'refund', status: 'settled' },
      { sku: 'ignored', quantity: 100, unitPriceCents: 100, kind: 'sale', status: 'pending' },
      { sku: 'beta', quantity: 2, unitPriceCents: 11, kind: 'sale', status: 'settled' },
      { sku: 'zero', quantity: 1, unitPriceCents: 7, kind: 'sale', status: 'settled' },
      { sku: 'zero', quantity: 1, unitPriceCents: 7, kind: 'refund', status: 'settled' },
    ];
    const before = JSON.stringify(records);
    const actual = summarize(records);
    const expected = { rows: [
      { sku: 'alpha', units: quantity - 1, netCents: quantity * price - 5 },
      { sku: 'beta', units: 2, netCents: 22 },
      { sku: 'zero', units: 0, netCents: 0 },
    ], totalUnits: quantity + 1, totalNetCents: quantity * price + 17 };
    assert.deepEqual(actual, expected, 'The repaired implementation must remain correct throughout the stream');
    assert.equal(JSON.stringify(records), before, 'The implementation must not mutate its inputs');
    digest = createHash('sha256').update(digest + '\n' + JSON.stringify(actual)).digest('hex');
    samples++;
  }

  if (Date.now() - lastCheckpoint >= 5000) await checkpoint();
  await delay(tickMs);
} while (Date.now() - startedAt < durationMs);

await checkpoint(true);
console.log(JSON.stringify({ finished: true, elapsedMs: Date.now() - startedAt, samples, digest }));
`;
}

/** Recompute the receipt independently from the model-written module and the executor's files. */
export function expectedSoakDigest(samples: number): string {
  assert(Number.isSafeInteger(samples) && samples > 0 && samples <= 3_000_000);
  let digest = 'gaia-ledger-soak-v1';
  for (let index = 0; index < samples; index++) {
    const quantity = index % 7 + 1;
    const price = index % 97 + 3;
    const report = { rows: [
      { sku: 'alpha', units: quantity - 1, netCents: quantity * price - 5 },
      { sku: 'beta', units: 2, netCents: 22 },
      { sku: 'zero', units: 0, netCents: 0 },
    ], totalUnits: quantity + 1, totalNetCents: quantity * price + 17 };
    digest = createHash('sha256').update(`${digest}\n${JSON.stringify(report)}`).digest('hex');
  }
  return digest;
}
