import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { it as test } from 'mocha';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface FixtureResult { code: number | null; ready: boolean; timedOut: boolean; stdout: string; stderr: string }
const fixture = fileURLToPath(new URL('../../acceptance/web/support/transport/FirecrawlAcceptanceFetch.fixture.ts', import.meta.url));

test('standalone Firecrawl guard admits one-page jobs only and reserves every dispatched request', async function () {
  this.timeout(60_000);

  const result = await runFixture('one-page');

  assertCompleted(result, 'one-page');
});

test('uncertain Firecrawl dispatch remains reserved and cannot silently start another job', async function () {
  this.timeout(60_000);

  const result = await runFixture('uncertain');

  assertCompleted(result, 'uncertain');
});

test('Firecrawl fixture rejects caller-selected paths before filesystem access', async function () {
  this.timeout(60_000);

  for (const directoryId of ['../gaia-firecrawl-guard-ABC123', '/tmp/gaia-firecrawl-guard-ABC123',
    'C:\\Temp\\gaia-firecrawl-guard-ABC123', 'gaia-firecrawl-guard-ABC123/../other',
    'gaia-firecrawl-guard-ABC123%2f..', '']) {
    const result = await runFixture('one-page', 35_000, directoryId);

    assert(!result.timedOut, result.stdout + result.stderr);
    assert.equal(result.code, 1, result.stdout + result.stderr);
    assert(!result.ready);
    assert.match(result.stderr, /Invalid Firecrawl fixture directory identifier/);
    assert(!result.stderr.includes('ENOENT'), 'Reject input before attempting filesystem lookup');
  }
});

test('slow and timed-out Firecrawl guards cannot replace the parent native fetch', async function () {
  this.timeout(30_000);

  const original = globalThis.fetch;
  const server = createServer((_request, response) => response.end('Native parent transport'));

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

  const address = server.address();

  assert(address && typeof address !== 'string');

  try {
    for (const mode of ['slow', 'hang'] as const) {
      const result = await runFixture(mode, mode === 'hang' ? 100 : 2000);

      assert(result.ready, result.stdout + result.stderr);

      if (mode === 'slow') assertCompleted(result, mode);
      else {
        assert(result.timedOut, result.stdout + result.stderr);
        assert.notEqual(result.code, 0);
      }

      assert.equal(globalThis.fetch, original);

      const response = await fetch(`http://127.0.0.1:${address.port}`, { signal: AbortSignal.timeout(2000) });

      assert.equal(await response.text(), 'Native parent transport');
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

function assertCompleted(result: FixtureResult, mode: string): void {
  assert(!result.timedOut, result.stdout + result.stderr);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert(result.stdout.includes(JSON.stringify({ event: 'completed', mode })), result.stdout);
}

async function runFixture(mode: string, executionTimeoutMs = 35_000, directoryId?: string): Promise<FixtureResult> {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'gaia-firecrawl-guard-'));
  const environment: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0' };

  for (const key of ['GAIA_WEB_LIVE_ACCEPTANCE', 'OPENAI_API_KEY', 'TAVILY_AI_API_KEY', 'FIRECRAWL_API_KEY']) delete environment[key];

  const child = spawn(process.execPath, ['--import', 'tsx', fixture, mode, directoryId ?? basename(directory)], {
    cwd: process.cwd(), env: environment, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const result: FixtureResult = { code: null, ready: false, timedOut: false, stdout: '', stderr: '' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expire = () => {
    result.timedOut = true;
    child.kill('SIGKILL');
  };

  timer = setTimeout(expire, 10_000);
  child.stdout.on('data', chunk => {
    result.stdout += String(chunk);

    if (!result.ready && result.stdout.includes(JSON.stringify({ event: 'ready', mode }))) {
      result.ready = true;
      clearTimeout(timer);
      timer = setTimeout(expire, executionTimeoutMs);
    }
  });
  child.stderr.on('data', chunk => { result.stderr += String(chunk); });
  const closed = new Promise<void>(resolve => {
    child.once('close', code => {
      result.code = code;
      resolve();
    });
  });
  const failed = new Promise<never>((_resolve, reject) => { child.once('error', reject); });

  try {
    await Promise.race([closed, failed]);

    return result;
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
    await closed;

    const canonical = await realpath(directory);
    const information = await lstat(directory);

    assert(information.isDirectory() && !information.isSymbolicLink(), 'Fixture ledger must remain an owned directory');
    assert.equal(canonical, resolve(directory));
    assert.equal(dirname(canonical), await realpath(tmpdir()));
    assert.match(basename(canonical), /^gaia-firecrawl-guard-[a-zA-Z0-9]+$/);
    await rm(canonical, { recursive: true, force: true });
  }
}
