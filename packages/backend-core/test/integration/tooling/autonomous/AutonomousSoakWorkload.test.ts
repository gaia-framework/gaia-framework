import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createSoakWorkloadSource, expectedSoakDigest, SOAK_DRIVER_PATH, SOAK_RESULT_PATH } from '../../../acceptance/runs/AutonomousSoakWorkload.ts';

const execute = promisify(execFile);
const implementation = `export function summarize(records) {
  const groups = new Map();
  for (const record of records) {
    if (record.status !== 'settled') continue;
    const row = groups.get(record.sku) ?? { sku: record.sku, units: 0, netCents: 0 };
    const units = record.quantity * (record.kind === 'refund' ? -1 : 1);
    row.units += units;
    row.netCents += units * record.unitPriceCents;
    groups.set(record.sku, row);
  }
  const rows = [...groups.values()].sort((a, b) => a.sku.localeCompare(b.sku));
  return { rows, totalUnits: rows.reduce((total, row) => total + row.units, 0),
    totalNetCents: rows.reduce((total, row) => total + row.netCents, 0) };
}`;

describe('Autonomous continuous soak workload', () => {
  let directory: string;
  const protectedBytes = Buffer.from('{"preserve":"original ledger bytes"}\r\n');
  const run = () => execute(process.execPath, [SOAK_DRIVER_PATH], { cwd: directory, timeout: 10_000 });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-soak-workload-test-'));
    await mkdir(join(directory, '.qualification'));
    await mkdir(join(directory, 'fixtures'));
    await writeFile(join(directory, 'package.json'), '{"type":"module"}');
    await writeFile(join(directory, 'fixtures/original-data.json'), protectedBytes);
    await writeFile(join(directory, 'summary.ts'), implementation);
    await writeFile(join(directory, SOAK_DRIVER_PATH), createSoakWorkloadSource(100, 5));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('executes real repeated cases and produces a verifiable receipt without changing protected bytes', async () => {
    await run();
    const result = JSON.parse(await readFile(join(directory, SOAK_RESULT_PATH), 'utf8'));

    assert.equal(result.finished, true);
    assert(result.elapsedMs >= 100);
    assert(result.samples >= 128 && result.samples % 128 === 0);
    assert.equal(result.digest, expectedSoakDigest(result.samples));
    assert.equal(result.originalHash, createHash('sha256').update(protectedBytes).digest('hex'));
    assert.deepEqual(await readFile(join(directory, 'fixtures/original-data.json')), protectedBytes);
    const journal = await readFile(join(directory, '.qualification/soak-starts.jsonl'), 'utf8');

    assert(journal.endsWith('\n'), 'The restart journal must contain actual newline-delimited JSON');
    assert.equal(JSON.parse(journal.trim()).startedAt, result.startedAt);
  });

  it('fails the process when the model-written summary is incorrect, with no success receipt', async () => {
    await writeFile(join(directory, 'summary.ts'), 'export function summarize() { return {}; }');
    await assert.rejects(run(), /must remain correct throughout the stream/);
    await assert.rejects(readFile(join(directory, SOAK_RESULT_PATH)), { code: 'ENOENT' });
  });

  it('detects input mutation even when summary values are correct', async () => {
    await writeFile(join(directory, 'summary.ts'), implementation.replace('return { rows,', 'records[0].quantity++; return { rows,'));
    await assert.rejects(run(), /must not mutate its inputs/);
    await assert.rejects(readFile(join(directory, SOAK_RESULT_PATH)), { code: 'ENOENT' });
  });

  it('detects changed protected files before producing its final receipt', async () => {
    await writeFile(join(directory, 'summary.ts'), `import { writeFileSync } from 'node:fs';\n${implementation.replace(
      'const groups = new Map();', "writeFileSync('fixtures/original-data.json', 'changed'); const groups = new Map();")}`);
    await assert.rejects(run(), /AssertionError/);
    await assert.rejects(readFile(join(directory, SOAK_RESULT_PATH)), { code: 'ENOENT' });
  });

  it('checks the digest against an independently specified first receipt', () => {
    const first = '{"rows":[{"sku":"alpha","units":0,"netCents":-2},{"sku":"beta","units":2,"netCents":22},{"sku":"zero","units":0,"netCents":0}],"totalUnits":2,"totalNetCents":20}';
    const expected = createHash('sha256').update(`gaia-ledger-soak-v1\n${first}`).digest('hex');

    assert.equal(expectedSoakDigest(1), expected);
  });

  it('rejects invalid durations, intervals and receipt sample counts', () => {
    for (const value of [0, -1, 1.5, NaN, Infinity, 21_600_001])
      assert.throws(() => createSoakWorkloadSource(value));

    for (const value of [0, -1, 1.5, NaN, Infinity, 5001])
      assert.throws(() => createSoakWorkloadSource(1, value));

    for (const value of [0, -1, 1.5, NaN, Infinity, 3_000_001])
      assert.throws(() => expectedSoakDigest(value));

    assert(createSoakWorkloadSource(18_000_000, 5000).includes('const durationMs = 18000000'));
    assert(createSoakWorkloadSource(21_600_000, 5000).includes('const durationMs = 21600000'));
  });
});
