import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { reviewedCase } from './AgentEvaluation.js';

async function prepare() {
  const [id, expectationFile, directory] = process.argv.slice(2);
  const { GAIA_EVAL_API_URL, GAIA_EVAL_TOKEN, GAIA_EVAL_RUN_ID } = process.env;

  if (!id || !expectationFile || !directory || !GAIA_EVAL_API_URL || !GAIA_EVAL_TOKEN) {
    throw new Error('Missing review settings');
  }
  const base = new URL(GAIA_EVAL_API_URL);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(local && base.protocol === 'http:')) throw new Error('Require HTTPS');
  if (base.username || base.password || base.search || base.hash) throw new Error('Invalid API address');

  const runId = z.guid().parse(GAIA_EVAL_RUN_ID);
  if ((await stat(expectationFile)).size > 64 * 1024) throw new Error('Expectation too large');
  const expected: unknown = JSON.parse(await readFile(expectationFile, 'utf8'));
  const url = new URL('/api/v1/runs/' + runId + '/inspection', base.origin);
  const get = async (path: string): Promise<unknown> => {
    const response = await fetch(url.href + path, {
      redirect: 'error', headers: { Authorization: 'Bearer ' + GAIA_EVAL_TOKEN }, signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Review unavailable');
    return response.json();
  };

  const { feedback } = z.object({ feedback: z.unknown() }).parse(await get(''));
  const { suite, sample } = reviewedCase(id, expected, feedback, await get('/sample'));

  // Create a new private dataset. Never overwrite an earlier review or append an unreviewed outcome.
  await mkdir(directory, { mode: 0o700 });
  await mkdir(join(directory, 'samples'), { mode: 0o700 });
  const options = { flag: 'wx', mode: 0o600 };
  await writeFile(join(directory, 'samples', id + '-1.json'), JSON.stringify(sample, null, 2) + '\n', options);
  await writeFile(join(directory, 'suite.json'), JSON.stringify(suite, null, 2) + '\n', options);
}

try {
  await prepare();
  console.log('Saved a rated case. Review the files before sharing. Use eval:agent to compare the outcome.');
} catch {
  console.error('Cannot prepare review. Check the rated Run, credentials, case ID, expectation and new output directory.');
  process.exitCode = 2;
}
