import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { startWebAuditStallFixture } from './support/WebAuditStallFixture.ts';
import { startWebAuditStallProvider, WEB_AUDIT_STALL_ANSWER, WEB_AUDIT_STALL_DRAFT } from './support/WebAuditStallProvider.ts';

type Fixture = Awaited<ReturnType<typeof startWebAuditStallFixture>>;
type Provider = Awaited<ReturnType<typeof startWebAuditStallProvider>>;
interface SavedCase {
  runId: string;
  conversationId: string;
  snapshot: Awaited<ReturnType<typeof snapshot>>;
}

describe('Full Run audit response stalled after native HTTP headers', function () {
  this.timeout(180_000);
  let fixture: Fixture;
  let provider: Provider;
  const saved: SavedCase[] = [];

  before(async () => {
    provider = await startWebAuditStallProvider();

    try { fixture = await startWebAuditStallFixture(provider.base); }
    catch (error) {
      await provider.close();

      throw error;
    }
  });

  after(async () => {
    try { await fixture?.close(); } finally { await provider?.close(); }
  });

  for (const status of [200, 400] as const) {
    it(`persists provider_timeout when HTTP ${status} audit body keeps trickling`, async () => {
      provider.mode = status === 200 ? 'timeout200' : 'timeout400';

      const counts = countsBefore(provider);
      const headers = fixture.headerCount();
      const { runId, conversationId } = await createRun(fixture, `Timeout ${status}`);
      const events = fixture.events(runId);

      void events.catch(() => {});

      await fixture.waitForAuditHeaders(headers, status);

      const started = Date.now();
      const run = await terminal(fixture, runId, 'failed');

      assert.equal(run.errorCode, 'provider_timeout');
      assert.equal(run.cancelRequestedAt, undefined, 'No Run cancellation or separate Run deadline caused the timeout');
      assert(Date.now() - started < 10_000, 'Existing SDK request timeout bounds the stalled audit body');

      const wire = await events;

      assert(!wire.includes(WEB_AUDIT_STALL_DRAFT), 'No private draft leaks through deltas or activity');
      assert.equal(eventNames(wire).filter(name => name === 'run.failed').length, 1);
      assert(!eventNames(wire).includes('run.cancelled'));
      assert(!eventNames(wire).includes('run.completed'));
      assert(!eventNames(wire).includes('message.completed'), 'Unverified private answer is never published');

      await verifyDurableTerminal(fixture, provider, runId, conversationId, counts, 'failed');
      saved.push({ runId, conversationId, snapshot: await snapshot(fixture, runId, conversationId) });
    });

    it(`persists cancellation while HTTP ${status} audit body is open`, async () => {
      provider.mode = status === 200 ? 'cancel200' : 'cancel400';

      const counts = countsBefore(provider);
      const headers = fixture.headerCount();
      const { runId, conversationId } = await createRun(fixture, `Cancellation ${status}`);
      const events = fixture.events(runId);

      void events.catch(() => {});

      await fixture.waitForAuditHeaders(headers, status);

      assert.equal(record(await fixture.request(`/runs/${runId}`)).status, 'running');

      const started = Date.now();

      await fixture.request(`/runs/${runId}/cancel`, {});

      const run = await terminal(fixture, runId, 'cancelled');

      assert.equal(typeof run.cancelRequestedAt, 'string');
      assert(Date.now() - started < 1_500, 'Cancellation settles well before the 5-second SDK timeout');

      const wire = await events;

      assert(!wire.includes(WEB_AUDIT_STALL_DRAFT), 'No private draft leaks through deltas or activity');

      const names = eventNames(wire);

      assert(names.includes('run.cancel_requested'));
      assert.equal(names.filter(name => name === 'run.cancelled').length, 1);
      assert(names.indexOf('run.cancel_requested') < names.indexOf('run.cancelled'));
      assert(!names.includes('run.failed'));
      assert(!names.includes('run.completed'));
      assert(!names.includes('message.completed'));

      await verifyDurableTerminal(fixture, provider, runId, conversationId, counts, 'cancelled');
      saved.push({ runId, conversationId, snapshot: await snapshot(fixture, runId, conversationId) });
    });
  }

  it('still completes a finite delayed audit with canonical saved sources', async () => {
    provider.mode = 'success';

    const counts = countsBefore(provider);
    const { runId, conversationId } = await createRun(fixture, 'Finite audit control');
    const events = fixture.events(runId);

    void events.catch(() => {});
    await terminal(fixture, runId, 'completed');

    const result = record(await fixture.request(`/runs/${runId}/result`));
    const message = record(result.message);

    assert(Array.isArray(message.content));

    const answer = message.content.map(record).filter(item => item.type === 'text').map(item => String(item.text)).join('\n');

    assert(answer.includes(WEB_AUDIT_STALL_ANSWER), 'The supported answer is retained as final prose, independently of tool results');
    assert(answer.includes('https://example.com/'), 'Final prose includes a normal recorded Markdown citation');
    assert(!JSON.stringify(message).includes(WEB_AUDIT_STALL_DRAFT));

    const sources = record(message.webSources);

    assert(Array.isArray(sources.entries) && sources.entries.length > 0);
    assert(sources.entries.some(entry => record(entry).citedInAnswer === true));

    const history = await fixture.request(`/conversations/${conversationId}/messages?includeIntermediate=true`);

    assert(Array.isArray(history));
    assert.deepEqual(history.find(item => record(item).id === message.id), message);

    const recovery = record(await fixture.request(`/runs/${runId}/recovery`));

    assert.deepEqual(record(recovery.partialMessage).webSources, sources);

    const completed = parseEvents(await events).find(event => event.name === 'run.completed');

    assert(completed);
    assert.deepEqual(record(completed.data).message, message);
    assert.equal(provider.auditRequests - counts.audit, 1);
    assert.equal(provider.extractionRequests - counts.extract, 1);
    saved.push({ runId, conversationId, snapshot: await snapshot(fixture, runId, conversationId) });
  });

  it('reopens the same SQL database without redispatching terminal Runs or losing evidence', async () => {
    assert.equal(saved.length, 5, 'Every fault and the successful control reached its asserted terminal state');

    const counts = countsBefore(provider);

    await fixture.restart();

    for (const item of saved) {
      assert.deepEqual(await snapshot(fixture, item.runId, item.conversationId), item.snapshot,
        `Saved result, history, recovery and replayed events survive restart: ${item.runId}`);
    }

    assert.deepEqual(countsBefore(provider), counts, 'No provider or extraction redispatch during terminal recovery');
  });
});

function countsBefore(provider: Provider) {
  return { audit: provider.auditRequests, extract: provider.extractionRequests, model: provider.modelRequests };
}

async function createRun(fixture: Fixture, title: string) {
  const conversationId = String(record(await fixture.request('/conversations', { title, model: 'openai/gpt-5.4-mini' })).id);
  const runId = String(record(await fixture.request('/runs', {
    conversationId, model: 'openai/gpt-5.4-mini', tools: [{ name: 'web' }],
    content: [{ type: 'text', text: 'Open https://example.com/ and explain its documented purpose with a citation.' }],
    settings: { maxTokens: 1024, reasoningEffort: 'none' }, providerStreamingEnabled: false,
  })).runId);

  assert.notEqual(runId, 'undefined');

  return { runId, conversationId };
}

async function terminal(fixture: Fixture, runId: string, expected: string) {
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    const run = record(await fixture.request(`/runs/${runId}`));

    if (['failed', 'completed', 'cancelled'].includes(String(run.status))) {
      assert.equal(run.status, expected, `Run failed qualification: ${JSON.stringify(run)}; ${fixture.diagnostics()}`);

      return run;
    }

    await delay(30);
  }

  throw new Error(`Run did not settle: ${fixture.diagnostics()}`);
}

async function snapshot(fixture: Fixture, runId: string, conversationId: string) {
  return {
    run: await fixture.request(`/runs/${runId}`), result: await fixture.request(`/runs/${runId}/result`),
    history: await fixture.request(`/conversations/${conversationId}/messages?includeIntermediate=true`),
    recovery: await fixture.request(`/runs/${runId}/recovery`), events: parseEvents(await fixture.events(runId)),
  };
}

async function verifyDurableTerminal(fixture: Fixture, provider: Provider, runId: string, conversationId: string,
  counts: ReturnType<typeof countsBefore>, expected: string): Promise<void> {
  const before = await snapshot(fixture, runId, conversationId);

  assert.equal(record(before.result).status, expected);
  assert.equal(record(before.recovery).status, expected);
  assert(Array.isArray(before.history));

  const content = before.history.flatMap(message => {
    const value = record(message);

    return value.role === 'assistant' && Array.isArray(value.content) ? value.content.map(record) : [];
  });

  assert(content.some(item => item.type === 'tool_invocation' && item.functionName === 'web_open' && item.status === 'completed'),
    'Successfully persisted extraction receipt survives private audit interruption');
  assert(!content.some(item => item.type === 'text' || item.type === 'intermediate_text'), 'No unverified answer saved');
  assert.equal(provider.auditRequests - counts.audit, 1, 'No silent retry or new audit pass');
  assert.equal(provider.extractionRequests - counts.extract, 1);

  const closedDeadline = Date.now() + 3_000;

  while (provider.closedAudits < provider.auditRequests && Date.now() < closedDeadline) await delay(20);

  assert.equal(provider.closedAudits, provider.auditRequests, 'Native audit request closed after timeout/cancellation');

  const requests = countsBefore(provider);
  const late = provider.lateAttempts;

  provider.releaseAudit();
  await delay(150);

  assert.equal(provider.lateAttempts, late + 1, 'Attempted late body after native socket interruption');
  assert.deepEqual(await snapshot(fixture, runId, conversationId), before, 'Late body cannot resurrect terminal Run or publish answer');
  assert.deepEqual(countsBefore(provider), requests, 'No additional provider or tool effects after terminal state');
}

function record(value: unknown): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value));

  return value as Record<string, unknown>;
}

function parseEvents(wire: string): { name: string; data: unknown }[] {
  return wire.replaceAll('\r\n', '\n').split('\n\n').flatMap(block => {
    const name = block.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim();
    const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');

    return name && data ? [{ name, data: JSON.parse(data) as unknown }] : [];
  });
}

function eventNames(wire: string): string[] {
  return parseEvents(wire).map(event => event.name);
}
