import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { it } from 'mocha';

it('finishes acceptance fetch guards before another suite uses the real provider transport', function () {
  this.timeout(110_000);

  const environment: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0' };

  for (const key of ['GAIA_WEB_LIVE_ACCEPTANCE', 'OPENAI_API_KEY', 'TAVILY_AI_API_KEY', 'FIRECRAWL_API_KEY']) delete environment[key];

  // Run the guard checks immediately before real socket use in a separate process.
  // Importing node:test fixtures into Mocha would overlap them with that later test.
  const result = spawnSync(process.execPath, [
    '--import', 'tsx', '../../node_modules/mocha/bin/mocha.js', '--no-config', '--timeout', '4000', '--exit',
    'test/integration/web/FirecrawlAcceptanceFetch.test.ts',
    'test/integration/web/WebAcceptanceSupport.test.ts',
    'test/integration/web/WebQualityEvidence.test.ts',
    'test/integration/tooling/providers/ProviderStreamDeadline.integration.test.ts',
  ], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    encoding: 'utf8', timeout: 100_000, windowsHide: true,
    env: environment,
  });
  const output = `${result.stdout}\n${result.stderr}`;

  assert.ifError(result.error);
  assert.equal(result.status, 0, output);
  assert.match(output, /standalone Firecrawl guard admits one-page jobs only/);
  assert.match(output, /cancels a provider stream that stalls after delivering HTTP headers/);
  assert(Number(output.match(/(\d+) passing/)?.[1]) >= 27, 'All acceptance and transport tests must run under Mocha');
  assert.doesNotMatch(output, /TAP version|not ok|\d+ failing/);
});
