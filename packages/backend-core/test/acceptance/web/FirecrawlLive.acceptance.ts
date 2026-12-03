import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { installFirecrawlAcceptanceFetch } from './support/transport/FirecrawlAcceptanceFetch.ts';

assert.equal(process.env.GAIA_WEB_LIVE_ACCEPTANCE, '1', 'Explicit live acceptance opt-in required');
assert(process.env.FIRECRAWL_API_KEY?.trim(), 'Allowlisted Firecrawl credential required');
const apiKey = process.env.FIRECRAWL_API_KEY!.trim();
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const ledger = join(root, 'artifacts/web-acceptance');
const output = join(ledger, `firecrawl-v2-${Date.now()}.json`);
const compiled = new URL('../../../build/src/core/infrastructure/ai/tools/implementations/firecrawl/', import.meta.url);
const files = (await readdir(compiled)).filter(name => name.endsWith('.js') && !name.endsWith('.test.js')).sort();

assert(files.length > 0, 'Build the candidate backend first');
const hash = createHash('sha256');

for (const file of files) { hash.update(file); hash.update(await readFile(new URL(file, compiled))); }

const { FirecrawlService } = await import(new URL('FirecrawlService.js', compiled).href);
const { FirecrawlTool } = await import(new URL('FirecrawlTool.js', compiled).href);
const config = sinon.createStubInstance(ConfigService);

config.getString.withArgs('integrations.firecrawl.apiKey').returns(apiKey);
const tool = new FirecrawlTool(new FirecrawlService(config));
const guard = installFirecrawlAcceptanceFetch(ledger);
const report: Record<string, unknown> = { at: new Date().toISOString(), compiledSha256: hash.digest('hex'),
  qualification: 'Compiled tool handlers and real Firecrawl v2; no model, Run persistence or full-site coverage assertion.' };

try {
  const context = { userId: 'firecrawl-acceptance', abortSignal: AbortSignal.timeout(90_000) };
  const scraped: unknown = JSON.parse(await tool.handle('scrape_url', { url: 'https://example.com/' }, context.userId, undefined, context));

  report.scrape = { markdown: scraped };
  assertExampleContent(scraped);
  report.scrape = { passed: true, markdown: scraped };
  const crawled: unknown = JSON.parse(await tool.handle('crawl_url', { url: 'https://example.com/', limit: 1 }, context.userId, undefined, context));

  report.crawl = { documents: crawled };

  assert(Array.isArray(crawled) && crawled.length === 1);
  assertExampleContent(crawled[0]?.markdown);

  assert.equal(crawled[0]?.metadata?.sourceURL, 'https://example.com/');
  assert.equal(crawled[0]?.metadata?.statusCode, 200);
  report.crawl = { passed: true, documents: crawled };
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = String(error).replaceAll(apiKey, '[redacted]');
  process.exitCode = 1;
} finally {
  guard.restore();
  report.dispatches = guard.dispatches;
  await mkdir(ledger, { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed: report.passed, dispatches: guard.dispatches, evidence: output }));
}

function assertExampleContent(markdown: unknown): void {
  // Main-content extraction can omit the page heading; verify substantive text.
  assert(typeof markdown === 'string' && /documentation examples/i.test(markdown)
    && /https:\/\/(?:www\.)?iana\.org\//i.test(markdown));
}
