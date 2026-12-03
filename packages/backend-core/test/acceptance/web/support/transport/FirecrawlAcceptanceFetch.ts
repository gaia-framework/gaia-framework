import assert from 'node:assert/strict';
import { reserveWebAcceptanceRequest } from '../budget/WebAcceptanceBudget.ts';

export interface FirecrawlDispatch {
  method: string;
  path: string;
  status?: number;
  providerStatus?: string;
  creditsUsed?: number;
}

/** A one-page legacy-tool qualification, independent of the managed web provider. */
export function installFirecrawlAcceptanceFetch(directory: string): { dispatches: FirecrawlDispatch[]; restore: () => void } {
  const nativeFetch = globalThis.fetch;
  const jobs = new Set<string>();
  const starts = new Set<string>();
  const dispatches: FirecrawlDispatch[] = [];
  let attempted = 0;

  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    assert.equal(url.origin, 'https://api.firecrawl.dev');
    assert(!url.username && !url.password && !url.hash);

    if (request.method === 'POST') {
      await validateStart(request, url);

      assert(!starts.has(url.pathname), 'Do not repeat an uncertain Firecrawl start');
      starts.add(url.pathname);
    } else {
      assert(['GET', 'DELETE'].includes(request.method));
      assert(jobs.has(url.pathname), 'Only this test\'s returned crawl job may be read or cancelled');
      assert([...url.searchParams.keys()].every(key => key === 'skip'));
      assert(!url.search || /^\?skip=\d+$/.test(url.search));
    }

    assert(attempted < 20, 'Firecrawl live test request ceiling reached');
    attempted += 1;
    // Status/cancellation reads also retain a conservative reservation; this is
    // deliberately not an assertion that the vendor bills those operations.
    await reserveWebAcceptanceRequest(directory, 'extract');

    const entry: FirecrawlDispatch = { method: request.method, path: url.pathname + url.search };

    dispatches.push(entry);

    const response = await nativeFetch(new Request(request, { redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]) }));

    entry.status = response.status;

    const body: unknown = await response.clone().json();

    recordResponse(body, entry);

    if (request.method === 'POST' && url.pathname === '/v2/crawl' && response.ok) {
      assert(body && typeof body === 'object' && 'id' in body && typeof body.id === 'string'
        && /^[a-zA-Z0-9-]+$/.test(body.id), 'Expected a v2 crawl job identity');
      jobs.add(`/v2/crawl/${body.id}`);
    }

    return response;
  };

  return { dispatches, restore: () => { globalThis.fetch = nativeFetch; } };
}

async function validateStart(request: Request, url: URL): Promise<void> {
  assert(['/v2/scrape', '/v2/crawl'].includes(url.pathname) && !url.search);

  const raw = await request.clone().text();

  assert(Buffer.byteLength(raw) < 5000);

  const body = JSON.parse(raw) as Record<string, unknown>;

  assert.equal(body.url, 'https://example.com/');

  const scrape = url.pathname === '/v2/scrape';
  const allowed = scrape ? ['url', 'formats', 'onlyMainContent', 'timeout', 'storeInCache']
    : ['url', 'limit', 'scrapeOptions'];

  assert(Object.keys(body).every(key => allowed.includes(key)), 'Unexpected paid Firecrawl option');

  if (!scrape) assert.equal(body.limit, 1, 'Live crawl must request exactly one page');

  const options = scrape ? body : body.scrapeOptions;

  assert(options && typeof options === 'object');
  assert(Object.keys(options).every(key => ['url', 'formats', 'onlyMainContent', 'timeout', 'storeInCache'].includes(key)));
  assert.deepEqual(Reflect.get(options, 'formats'), ['markdown']);
}

function recordResponse(body: unknown, entry: FirecrawlDispatch): void {
  if (!body || typeof body !== 'object') return;

  const status = Reflect.get(body, 'status');
  const credits = Reflect.get(body, 'creditsUsed');

  if (typeof status === 'string') entry.providerStatus = status;

  if (typeof credits === 'number') entry.creditsUsed = credits;
}
