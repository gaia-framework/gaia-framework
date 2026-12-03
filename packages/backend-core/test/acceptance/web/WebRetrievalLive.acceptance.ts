import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startWebBackendFixture } from './support/runtime/WebBackendFixture.ts';

const fixture = await startWebBackendFixture();
let keptAlive = false;

try {
  const conversationId = await conversation('Saved web sources acceptance');
  const runId = await run(conversationId,
    'Use web_search for "site:developer.mozilla.org JavaScript Array map" with basic search and maxResults 2. '
    + 'Then use web_open on a returned sourceRef and web_find for "callback" in that opened source. '
    + 'Answer briefly how map works and cite the actual retrieved page URL using a Markdown link. Do not use any other tools.');
  const events = fixture.events(runId);

  void events.catch(() => {});
  await waitForTerminal(runId, 'completed');
  const result = record((await request(`/runs/${runId}/result`)).value);
  const message = record(result.message);
  const sources = record(message.webSources);

  assert.equal(sources.version, 1);
  assert(Array.isArray(sources.entries) && sources.entries.length > 0, 'Saved message must contain web sources');
  assert(sources.entries.some(entry => record(entry).observedKind === 'search_result'), 'Search observation saved');
  assert(sources.entries.some(entry => record(entry).observedKind === 'extracted_page'), 'Opened page observation saved');
  assert(sources.entries.some(entry => record(entry).citedInAnswer === true), 'A retrieved source is cited in the answer');
  const history = (await request(`/conversations/${conversationId}/messages?includeIntermediate=true`)).value;

  assert(Array.isArray(history));
  const saved = history.map(record).find(item => item.id === message.id);

  assert(saved, 'Saved answer exists in history');
  assert.deepEqual(saved.webSources, sources, 'History sources equal saved result');
  const recovery = record((await request(`/runs/${runId}/recovery`)).value);

  assert.deepEqual(record(recovery.partialMessage).webSources, sources, 'Recovery sources equal saved result');
  const terminal = parseCompletedEvent(await events);

  assert.deepEqual(record(terminal.message).webSources, sources, 'Terminal event sources equal saved result');
  const firecrawl = await fixture.firecrawlSmoke();

  assert.equal(firecrawl.url, 'https://example.com/');
  assert(firecrawl.characters > 0, 'Real Firecrawl extraction returned content');

  const cancelledConversationId = await conversation('Cancelled web acceptance');
  const cancelledRunId = await run(cancelledConversationId,
    'Use web_search with basic search and maxResults 1 to look up MDN JavaScript Array map, then briefly summarize the result.');

  await request(`/runs/${cancelledRunId}/cancel`, {});
  await waitForTerminal(cancelledRunId, 'cancelled');
  const cancelledRecovery = record((await request(`/runs/${cancelledRunId}/recovery`)).value);

  assert.equal(cancelledRecovery.status, 'cancelled');
  await mkdir(fixture.ledger, { recursive: true });
  await writeFile(join(fixture.ledger, 'last-result.json'), JSON.stringify({
    at: new Date().toISOString(), base: fixture.base, conversationId, runId, cancelledRunId,
    sourceCount: sources.entries.length, resultHistoryRecoveryTerminalEqual: true, cancellation: 'cancelled',
    firecrawlSmoke: firecrawl,
  }, null, 2));
  console.log('Web acceptance passed: saved result/history/recovery/terminal sources agree; cancellation passed.');

  if (process.env.GAIA_WEB_ACCEPTANCE_KEEP_ALIVE === '1') {
    await writeFile(join(fixture.directory, 'browser-login.json'), JSON.stringify({ ...fixture.browserLogin, conversationId }, null, 2));
    console.log(`Disposable backend ready at ${fixture.base}; synthetic browser login: ${join(fixture.directory, 'browser-login.json')}`);
    keptAlive = true;
    const shutdown = () => { void fixture.close().then(() => process.exit(0)); };

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    await new Promise<void>(() => {});
  }
} finally {
  if (!keptAlive) await fixture.close();
}

function record(value: unknown): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value));

  return value as Record<string, unknown>;
}

async function request(route: string, body?: unknown) {
  const response = await fixture.request(route, body);
  const failureCode = response.value && typeof response.value === 'object' && 'code' in response.value
    && typeof response.value.code === 'string' ? response.value.code : 'none';

  assert([200, 202].includes(response.status), `Candidate HTTP ${response.status} at ${route} (${failureCode})`);

  return response;
}

async function conversation(title: string): Promise<string> {
  const response = record((await request('/conversations', { title, model: 'openai/gpt-5.4-mini' })).value);

  assert.equal(typeof response.id, 'string');

  return String(response.id);
}

async function run(conversationId: string, text: string): Promise<string> {
  const response = record((await request('/runs', {
    conversationId, model: 'openai/gpt-5.4-mini', content: [{ type: 'text', text }], tools: [{ name: 'web' }],
    settings: { maxTokens: 1024, reasoningEffort: 'none' }, providerStreamingEnabled: true,
  })).value);

  assert.equal(typeof response.runId, 'string');

  return String(response.runId);
}

async function waitForTerminal(runId: string, expected: string): Promise<void> {
  const deadline = Date.now() + 120_000;

  while (Date.now() < deadline) {
    const state = record((await request(`/runs/${runId}`)).value);

    if (['completed', 'cancelled', 'failed'].includes(String(state.status))) {
      const code = typeof state.errorCode === 'string' ? state.errorCode : 'none';

      assert.equal(state.status, expected, `Candidate Run terminal status (error code: ${code})`);

      return;
    }

    await delay(250);
  }

  await request(`/runs/${runId}/cancel`, {});

  throw new Error('Web acceptance Run timed out; cancelled without retry');
}

function parseCompletedEvent(wire: string): Record<string, unknown> {
  const completed = wire.replaceAll('\r\n', '\n').split('\n\n').find(event => event.split('\n').includes('event: run.completed'));

  assert(completed, 'Run stream contains canonical completion');

  const data = completed.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');

  return record(JSON.parse(data));
}
