import assert from 'node:assert/strict';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { installFirecrawlAcceptanceFetch } from './FirecrawlAcceptanceFetch.ts';

const mode = process.argv[2];
const directoryId = process.argv[3];

// Accept only the generated name, never a caller-selected filesystem path.
if (!directoryId || !/^gaia-firecrawl-guard-[a-zA-Z0-9]{6}$/.test(directoryId)) {
  throw new Error('Invalid Firecrawl fixture directory identifier');
}

const temporaryRoot = await realpath(tmpdir());
const directory = join(temporaryRoot, directoryId);
const canonical = await realpath(directory);
const information = await lstat(directory);

assert(information.isDirectory() && !information.isSymbolicLink(), 'Fixture ledger must be an owned directory');
assert.equal(canonical, resolve(directory));
assert.equal(dirname(canonical), temporaryRoot);
assert.match(basename(canonical), /^gaia-firecrawl-guard-[a-zA-Z0-9]+$/);
// A killed outer test process must not leave this fixture running indefinitely.
const watchdog = setTimeout(() => process.exit(124), 45_000);
const ready = () => console.log(JSON.stringify({ event: 'ready', mode }));

try {
  if (mode === 'one-page') await onePage(directory);
  else if (mode === 'uncertain') await uncertain(directory);
  else if (mode === 'slow' || mode === 'hang') await controlledTransport(directory, mode);
  else assert.fail('Unknown Firecrawl guard fixture mode');

  console.log(JSON.stringify({ event: 'completed', mode }));
} finally { clearTimeout(watchdog); }

async function onePage(directory: string): Promise<void> {
  const original = globalThis.fetch;
  const attempts: string[] = [];

  globalThis.fetch = async input => {
    const request = new Request(input);

    attempts.push(`${request.method} ${request.url}`);

    return Response.json(request.method === 'POST' ? { success: true, id: 'job-1' }
      : { status: 'completed', creditsUsed: 1, data: [] });
  };

  const guard = installFirecrawlAcceptanceFetch(directory);
  const post = (path: string, body: unknown) => fetch(`https://api.firecrawl.dev${path}`, { method: 'POST', body: JSON.stringify(body) });
  const crawl = { url: 'https://example.com/', limit: 1, scrapeOptions: { formats: ['markdown'], onlyMainContent: true } };

  ready();

  try {
    await assert.rejects(post('/v2/crawl', { ...crawl, limit: 1000 }));
    await assert.rejects(post('/v2/crawl', { ...crawl, scrapeOptions: { formats: ['json'] } }));
    await assert.rejects(post('/v2/crawl', { ...crawl, scrapeOptions: { formats: ['markdown'], actions: [{}] } }));
    await assert.rejects(post('/v2/crawl', { ...crawl, url: 'https://other.example/' }));
    await assert.rejects(post('/v0/crawl', crawl));
    await assert.rejects(fetch('https://other.example/v2/crawl'));
    await assert.rejects(fetch('https://api.firecrawl.dev/v2/crawl/other-job'));
    assert.equal(attempts.length, 0);
    await post('/v2/crawl', crawl);

    await assert.rejects(post('/v2/crawl', crawl), /uncertain.*start/);
    await assert.rejects(fetch('https://api.firecrawl.dev/v2/crawl/job-1?other=1'));
    await fetch('https://api.firecrawl.dev/v2/crawl/job-1?skip=1');
    await fetch('https://api.firecrawl.dev/v2/crawl/job-1', { method: 'DELETE' });

    assert.equal(attempts.length, 3);
    assert.equal(guard.dispatches[1].creditsUsed, 1);

    const concurrent = await Promise.allSettled(Array.from({ length: 25 }, () => fetch('https://api.firecrawl.dev/v2/crawl/job-1')));
    const rejectionReasons = concurrent.filter(result => result.status === 'rejected').map(result => String(result.reason));

    assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 17, JSON.stringify(rejectionReasons));
    assert.equal(attempts.length, 20, 'Concurrent polling must not bypass the independent request ceiling');

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.reduce((sum: number, item: { cents: number }) => sum + item.cents, 0), 100);
  } finally {
    guard.restore();
    globalThis.fetch = original;
  }
}

async function uncertain(directory: string): Promise<void> {
  const original = globalThis.fetch;
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts += 1;

    throw new Error('Uncertain response');
  };

  const guard = installFirecrawlAcceptanceFetch(directory);
  const start = () => fetch('https://api.firecrawl.dev/v2/scrape', { method: 'POST',
    body: JSON.stringify({ url: 'https://example.com/', formats: ['markdown'] }) });

  ready();

  try {
    await assert.rejects(start(), /Uncertain response/);
    await assert.rejects(start(), /uncertain.*start/);
    assert.equal(attempts, 1);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, 1);
  } finally {
    guard.restore();
    globalThis.fetch = original;
  }
}

async function controlledTransport(directory: string, mode: 'slow' | 'hang'): Promise<void> {
  const original = globalThis.fetch;

  globalThis.fetch = async () => {
    // Readiness means the guard has reserved and entered the fake transport;
    // slow child startup cannot masquerade as a guard-installed timeout.
    ready();

    if (mode === 'hang') return new Promise<Response>(() => {});

    await delay(150);

    return Response.json({ success: true, data: { markdown: 'Offline fixture' } });
  };

  const guard = installFirecrawlAcceptanceFetch(directory);

  try {
    await fetch('https://api.firecrawl.dev/v2/scrape', { method: 'POST',
      body: JSON.stringify({ url: 'https://example.com/', formats: ['markdown'] }) });
    assert.equal(guard.dispatches.length, 1);
  } finally {
    guard.restore();
    globalThis.fetch = original;
  }
}
