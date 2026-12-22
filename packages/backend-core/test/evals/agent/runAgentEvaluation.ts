import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateSuite } from './AgentEvaluation.js';

async function readJson(file: string): Promise<unknown> {
  if ((await stat(file)).size > 4_194_304) throw new Error('Dataset exceeds the size limit');
  return JSON.parse(await readFile(file, 'utf8'));
}

try {
  const directory = process.argv[2] ?? fileURLToPath(new URL('./fixtures/', import.meta.url));
  const samples = process.argv[3] ?? join(directory, 'samples');
  const report = await evaluateSuite(await readJson(join(directory, 'suite.json')),
    (id, turn) => readJson(join(samples, id + '-' + turn + '.json')));

  console.log(JSON.stringify(report, null, 2));
  if (report.failed) process.exitCode = 1;
} catch {
  // Validation errors can contain private input. Do not print unapproved sample contents in CI.
  console.error('Cannot evaluate agent dataset. Check suite.json, file names and version 1 sample schemas.');
  process.exitCode = 2;
}
