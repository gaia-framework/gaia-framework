import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { it as test } from 'mocha';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { reserveWebAcceptanceRequest } from '../../acceptance/web/support/budget/WebAcceptanceBudget.ts';
import { installWebAcceptanceFetch, webAcceptanceModelInputLimit } from '../../acceptance/web/support/transport/WebAcceptanceFetch.ts';

test('real Google SDK streams retain request cancellation through GC, timeout, completion and body cancellation', async () => {
  const fixture = fileURLToPath(new URL('../../acceptance/web/support/transport/WebAcceptanceFetchStream.fixture.ts', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', fixture], { timeout: 12_000 });
  const result = JSON.parse(stdout);

  assert.equal(result.runtime, process.version);
  assert.deepEqual(result.results.map((item: { mode: string }) => item.mode), ['headers', 'partial', 'upstream', 'cancel', 'complete']);
  assert.equal(result.temporaryReservationCents, 125);
}).timeout(15_000);

test('opt-in model traces retain bounded function context without credential headers or URL keys', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-model-trace-'));
  const previous = globalThis.fetch;

  globalThis.fetch = async () => Response.json({});

  try {
    const fixture = installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true);
    const response = await fetch('https://api.openai.com/v1/responses?key=PRIVATE_QUERY_KEY', { method: 'POST',
      headers: { authorization: 'Bearer PRIVATE_HEADER_KEY' },
      body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024,
        input: 'Generated test conversation', tools: [{ type: 'function', name: 'web_open' }] }) });

    await response.text();
    await fetch('https://api.tavily.com/search', { method: 'POST', body: JSON.stringify({
        api_key: 'PRIVATE_TAVILY_BODY_KEY', query: 'Generated query', max_results: 3, search_depth: 'basic',
      }) });

    assert.deepEqual(await fixture.flushModelTraces(), { complete: true, pending: 0, failed: 0 });

    const files = await readdir(join(directory, 'model-requests'));

    assert.equal(files.length, 4);

    const requestFile = files.find(file => !file.includes('.json.'))!;
    const text = await readFile(join(directory, 'model-requests', requestFile), 'utf8');
    const trace = JSON.parse(text);

    assert.equal(trace.operation, '/v1/responses');
    assert.equal(trace.requestTimeoutMs, 120_000);
    assert.equal(trace.inputLimitBytes, webAcceptanceModelInputLimit('openai/gpt-5.4-mini'));
    assert.equal(trace.body.tools[0].name, 'web_open');
    assert(!text.includes('PRIVATE_QUERY_KEY'));
    assert(!text.includes('PRIVATE_HEADER_KEY'));
    assert(!text.includes('PRIVATE_TAVILY_BODY_KEY'));
    assert.equal(await readFile(join(directory, 'model-requests', `${requestFile}.response.json`), 'utf8'), '{}');

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, 2);
  } finally {
    globalThis.fetch = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('acceptance uses bounded model deadlines separately from search and extraction deadlines', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-timeout-selection-'));
  const previousFetch = globalThis.fetch;
  const previousTimeout = globalThis.setTimeout;
  const deadlines: number[] = [];

  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, milliseconds?: number, ...args: unknown[]) => {
    deadlines.push(milliseconds!);

    return previousTimeout(callback, milliseconds, ...args);
  }) as typeof setTimeout;
  globalThis.fetch = async () => Response.json({});

  const send = (url: string, body: object) => fetch(url, { method: 'POST', body: JSON.stringify(body) });

  try {
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');
    await send('https://api.openai.com/v1/responses', { model: 'gpt-5.4-mini', max_output_tokens: 1024 });
    await send('https://api.anthropic.com/v1/messages', { model: 'claude-haiku-4-5-20251001', max_tokens: 1024 });
    await send('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
      { generationConfig: { maxOutputTokens: 1024 } });
    await send('https://api.tavily.com/search', { max_results: 3, search_depth: 'basic' });
    await send('https://api.tavily.com/extract', { urls: ['https://example.com/'] });
    await send('https://api.firecrawl.dev/v2/scrape', { url: 'https://example.com/' });
    await send('http://127.0.0.1:43210/local', {});

    await assert.rejects(send('https://unexpected.example/model', {}));
    assert.deepEqual(deadlines, [120_000, 120_000, 120_000, 45_000, 45_000, 45_000]);
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.setTimeout = previousTimeout;
    await rm(directory, { recursive: true, force: true });
  }
});

for (const cancellation of ['upstream', 'deadline'] as const) {
  test(`model ${cancellation} cancellation terminates the streamed body and retains its prior reservation`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-web-timeout-abort-'));
    const previousFetch = globalThis.fetch;
    const previousTimeout = globalThis.setTimeout;
    const upstream = new AbortController();
    let expire: (() => void) | undefined;
    let dispatchedSignal: AbortSignal | undefined;
    const reason = new Error(`Synthetic ${cancellation} cancellation`);

    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, milliseconds?: number, ...args: unknown[]) => {
      assert.equal(milliseconds, 120_000);
      expire = () => callback(...args);

      return previousTimeout(() => {}, milliseconds);
    }) as typeof setTimeout;
    globalThis.fetch = async input => {
      const request = new Request(input);

      dispatchedSignal = request.signal;

      const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

      assert.equal(ledger.reservations.length, 1);
      assert.equal(ledger.reservations[0].cents, 25);

      return new Response(new ReadableStream({ start(controller) {
          request.signal.addEventListener('abort', () => controller.error(request.signal.reason), { once: true });
        } }), { headers: { 'content-type': 'text/event-stream' } });
    };

    try {
      installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

      const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST', signal: upstream.signal,
        body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) });
      const reading = response.text();

      if (cancellation === 'upstream') upstream.abort(reason);
      else expire!();

      await assert.rejects(reading, actual => actual === dispatchedSignal?.reason);

      if (cancellation === 'upstream') assert.equal(dispatchedSignal?.reason, reason);
      else assert.equal(dispatchedSignal?.reason.name, 'TimeoutError');

      const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

      assert.equal(ledger.reservations.length, 1);
      assert.equal(ledger.reservations[0].cents, 25);
    } finally {
      globalThis.fetch = previousFetch;
      globalThis.setTimeout = previousTimeout;
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('persisted pre-dispatch reservations cannot exceed $20 across repeated runs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-test-'));

  try {
    const reservations = Array.from({ length: 79 }, () => ({ kind: 'model', cents: 25, at: 'test' }));

    await writeFile(join(directory, 'budget.json'), JSON.stringify({ version: 1, ceilingCents: 2000, reservations }));
    await reserveWebAcceptanceRequest(directory, 'model');

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search'), /ceiling exhausted/);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, 80);
    assert.equal(ledger.reservations.reduce((sum: number, item: { cents: number }) => sum + item.cents, 0), 2000);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('an explicitly authorized increase preserves earlier reservations and is not inferred from the ledger', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-increase-'));

  try {
    const reservations = Array.from({ length: 80 }, () => ({ kind: 'model', cents: 25, at: 'earlier' }));

    await writeFile(join(directory, 'budget.json'), JSON.stringify({ version: 1, ceilingCents: 2000, reservations }));
    await reserveWebAcceptanceRequest(directory, 'model', 3500);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.ceilingCents, 3500);
    assert.deepEqual(ledger.reservations.slice(0, 80), reservations);
    assert.equal(ledger.reservations.length, 81);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 2000), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', Number.NaN), /Invalid/);
    await reserveWebAcceptanceRequest(directory, 'search', 11000);

    const increased = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(increased.ceilingCents, 11000);
    assert.deepEqual(increased.reservations.slice(0, 80), reservations);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 2000), /ceiling exhausted/);
    await reserveWebAcceptanceRequest(directory, 'search', 13970);

    const followup = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(followup.ceilingCents, 13970);
    assert.deepEqual(followup.reservations.slice(0, 80), reservations);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 2000), /ceiling exhausted/);
    await reserveWebAcceptanceRequest(directory, 'search', 15470);

    const current = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(current.ceilingCents, 15470);
    assert.deepEqual(current.reservations.slice(0, 80), reservations);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 2000), /ceiling exhausted/);
    await reserveWebAcceptanceRequest(directory, 'search', 16970);

    const extended = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(extended.ceilingCents, 16970);
    assert.deepEqual(extended.reservations.slice(0, current.reservations.length), current.reservations);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 2000), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 96971), /Invalid/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('conservative recovery carry-forward counts toward exhaustion and preserves recorded attempts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-recovery-'));

  try {
    const carryForward = { cents: 13970, at: '2026-10-21T12:00:00.000Z',
      reason: 'Conservative charge of the prior authorized ceiling after ledger corruption', sourceSha256: 'a'.repeat(64) };
    const reservations = Array.from({ length: 59 }, () => ({ kind: 'model', cents: 25, at: 'earlier' }));

    await writeFile(join(directory, 'budget.json'), JSON.stringify({ version: 1, ceilingCents: 15470, carryForward, reservations }));
    await reserveWebAcceptanceRequest(directory, 'model', 15470);

    const text = await readFile(join(directory, 'budget.json'), 'utf8');
    const ledger = JSON.parse(text);

    assert.deepEqual(ledger.carryForward, carryForward);
    assert.deepEqual(ledger.reservations.slice(0, 59), reservations);
    assert.equal(ledger.reservations.length, 60);
    assert.equal(ledger.carryForward.cents + ledger.reservations.reduce((sum: number, item: { cents: number }) => sum + item.cents, 0), 15470);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 15470), /ceiling exhausted/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), text);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('an explicitly authorized cumulative extension to 26970 preserves carry-forward and every earlier reservation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-cohort-extension-'));
  const previous = process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

  delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

  try {
    const carryForward = { cents: 13970, at: '2026-10-21T12:00:00.000Z',
      reason: 'Conservative prior allowance', sourceSha256: 'e'.repeat(64) };
    const reservations = [...Array.from({ length: 249 }, () => ({ kind: 'model', cents: 25, at: 'earlier' })),
    { kind: 'search', cents: 5, at: 'earlier' }];
    const prior = JSON.stringify({ version: 1, ceilingCents: 20970, carryForward, reservations });

    await writeFile(join(directory, 'budget.json'), prior);

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search'), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 96971), /Invalid explicitly authorized acceptance ceiling/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), prior);

    await reserveWebAcceptanceRequest(directory, 'model', 26970);

    const current = await readFile(join(directory, 'budget.json'), 'utf8');
    const ledger = JSON.parse(current);

    assert.equal(ledger.ceilingCents, 26970);
    assert.deepEqual(ledger.carryForward, carryForward);
    assert.deepEqual(ledger.reservations.slice(0, reservations.length), reservations);
    assert.equal(ledger.reservations.length, reservations.length + 1);
    assert.equal(ledger.carryForward.cents + ledger.reservations.reduce((sum: number, item: { cents: number }) => sum + item.cents, 0), 20225);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search'), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 96971), /Invalid explicitly authorized acceptance ceiling/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), current);
  } finally {
    if (previous === undefined) delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;
    else process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS = previous;

    await rm(directory, { recursive: true, force: true });
  }
});

test('an explicit 31970 ceiling extends an exhausted 30970 allowance without resetting accounting', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-final-extension-'));
  const previous = process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

  delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

  try {
    const carryForward = { cents: 13970, at: '2026-10-21T12:00:00.000Z',
      reason: 'Conservative prior allowance', sourceSha256: 'f'.repeat(64) };
    const reservations = [...Array.from({ length: 679 }, () => ({ kind: 'model', cents: 25, at: 'earlier' })),
    ...Array.from({ length: 5 }, () => ({ kind: 'search', cents: 5, at: 'earlier' }))];
    const prior = JSON.stringify({ version: 1, ceilingCents: 30970, carryForward, reservations });

    await writeFile(join(directory, 'budget.json'), prior);

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'model'), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 30970), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 96971), /Invalid explicitly authorized acceptance ceiling/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), prior);

    await reserveWebAcceptanceRequest(directory, 'model', 31970);

    const current = await readFile(join(directory, 'budget.json'), 'utf8');
    const ledger = JSON.parse(current);

    assert.equal(ledger.ceilingCents, 31970);
    assert.deepEqual(ledger.carryForward, carryForward);
    assert.deepEqual(ledger.reservations.slice(0, reservations.length), reservations);
    assert.equal(ledger.reservations.length, reservations.length + 1);
    assert.equal(ledger.reservations.at(-1).kind, 'model');
    assert.equal(ledger.reservations.at(-1).cents, 25);
    assert.equal(ledger.carryForward.cents + ledger.reservations.reduce((sum: number, item: { cents: number }) => sum + item.cents, 0), 30995);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search'), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 30970), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 96971), /Invalid explicitly authorized acceptance ceiling/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), current);
  } finally {
    if (previous === undefined) delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;
    else process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS = previous;

    await rm(directory, { recursive: true, force: true });
  }
});

test('carry-forward does not authorize spending above the default or a lower explicit ceiling', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-recovery-default-'));
  const previous = process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

  delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

  try {
    const carryForward = { cents: 13970, at: '2026-10-21T12:00:00.000Z', reason: 'Prior ceiling', sourceSha256: 'b'.repeat(64) };
    const text = JSON.stringify({ version: 1, ceilingCents: 15470, carryForward, reservations: [] });

    await writeFile(join(directory, 'budget.json'), text);

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search'), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 13970), /ceiling exhausted/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), text);
    await reserveWebAcceptanceRequest(directory, 'search', 15470);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.deepEqual(ledger.carryForward, carryForward);
    assert.equal(ledger.reservations.length, 1);
    assert.equal(ledger.reservations[0].cents, 5);
  } finally {
    if (previous === undefined) delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;
    else process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS = previous;

    await rm(directory, { recursive: true, force: true });
  }
});

test('malformed carry-forward and impossible ledger totals are rejected without replacing prior data', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-recovery-invalid-'));
  const valid = { cents: 13970, at: '2026-10-21T12:00:00.000Z', reason: 'Prior ceiling', sourceSha256: 'c'.repeat(64) };
  const malformed: unknown[] = [null, [], {},
    ...[-1, 0.5, '13970', 96971, Number.MAX_SAFE_INTEGER + 1].map(cents => ({ ...valid, cents })),
    ...['', 'not a timestamp', '0', '2026-02-31T12:00:00.000Z', 123].map(at => ({ ...valid, at })),
    ...['', '   ', 123].map(reason => ({ ...valid, reason })),
    ...['', 'c'.repeat(63), 'g'.repeat(64), 123].map(sourceSha256 => ({ ...valid, sourceSha256 })),
  ];

  try {
    for (const carryForward of malformed) {
      const text = JSON.stringify({ version: 1, ceilingCents: 15470, carryForward, reservations: [] });

      await writeFile(join(directory, 'budget.json'), text);

      await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 15470), /Invalid web acceptance carry-forward/);
      assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), text);
    }

    for (const ledger of [
      { version: 1, ceilingCents: 15470, carryForward: { ...valid, cents: 15470 }, reservations: [{ kind: 'search', cents: 5, at: 'earlier' }] },
      { version: 1, ceilingCents: 2000, reservations: Array.from({ length: 81 }, () => ({ kind: 'model', cents: 25, at: 'earlier' })) },
      { version: 1, ceilingCents: 96971, reservations: [] },
    ]) {
      const text = JSON.stringify(ledger);

      await writeFile(join(directory, 'budget.json'), text);

      await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 15470), /Invalid web acceptance ledger/);
      assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), text);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('zero carry-forward is valid and the hard maximum remains an explicit bounded ceiling', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-maximum-'));

  try {
    const carryForward = { cents: 0, at: '2026-10-21T12:00:00.000Z', reason: 'Verified no prior charges', sourceSha256: 'D'.repeat(64) };

    await writeFile(join(directory, 'budget.json'), JSON.stringify({ version: 1, ceilingCents: 2000, carryForward, reservations: [] }));

    for (const ceiling of [-1, 1999, 2000.5, 96971, Number.MAX_SAFE_INTEGER + 1, Number.POSITIVE_INFINITY, Number.NaN]) {
      await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', ceiling), /Invalid explicitly authorized acceptance ceiling/);
    }

    await reserveWebAcceptanceRequest(directory, 'search', 96970);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.ceilingCents, 96970);
    assert.deepEqual(ledger.carryForward, carryForward);
    assert.equal(ledger.reservations.length, 1);
    assert.deepEqual(await readdir(directory), ['budget.json']);

    const exhausted = JSON.stringify({ ...ledger, carryForward: { ...carryForward, cents: 96970 }, reservations: [] });

    await writeFile(join(directory, 'budget.json'), exhausted);

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 96970), /ceiling exhausted/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), exhausted);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a new allowance cannot legitimize an impossible prior ledger total', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-corrupt-extension-'));

  try {
    const carryForward = { cents: 92970, at: '2026-10-21T12:00:00.000Z', reason: 'Prior allowance', sourceSha256: 'a'.repeat(64) };
    const prior = JSON.stringify({ version: 1, ceilingCents: 92970, carryForward,
      reservations: [{ kind: 'search', cents: 5, at: 'earlier' }] });

    await writeFile(join(directory, 'budget.json'), prior);

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 96970), /Invalid web acceptance ledger total/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), prior);
    assert.deepEqual(await readdir(directory), ['budget.json']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('corrupt ledgers and stale pending writes require inspection without silently resetting accounting', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-corruption-'));

  try {
    const corrupt = '\0'.repeat(100);

    await writeFile(join(directory, 'budget.json'), corrupt);

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 15470), SyntaxError);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), corrupt);

    const text = JSON.stringify({ version: 1, ceilingCents: 2000, reservations: [] });

    await writeFile(join(directory, 'budget.json'), text);
    await writeFile(join(directory, 'budget.json.pending'), 'Unreviewed interrupted write');

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search'), { code: 'EEXIST' });
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), text);
    assert.equal(await readFile(join(directory, 'budget.json.pending'), 'utf8'), 'Unreviewed interrupted write');
    assert.deepEqual((await readdir(directory)).sort(), ['budget.json', 'budget.json.pending']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('fetch guard rejects other hosts and oversized models, and charges uncertain vendor attempts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-fetch-test-'));
  const previous = globalThis.fetch;
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts += 1;

    throw new Error('Synthetic network interruption');
  };
  installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

  const send = (url: string, body: unknown) => fetch(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

  try {
    await assert.rejects(send('https://unexpected.example/search', {}), /forbids this vendor/);
    await assert.rejects(send('https://api.openai.com/v1/responses', { model: 'gpt-5.4-mini', max_output_tokens: 2048 }), /1024/);
    await assert.rejects(send('https://api.openai.com/v1/responses', { model: 'other', max_output_tokens: 1024 }), /gpt-5.4-mini/);
    await assert.rejects(send('https://api.openai.com/v1/responses', { model: 'gpt-5.4-mini', max_output_tokens: 1024,
      input: 'x'.repeat(200_001) }), /200000 bytes/);
    await assert.rejects(send('https://api.openai.com/v1/responses', { model: 'gpt-5.4-mini', max_output_tokens: 1024,
      input: [{ content: [{ type: 'input_image', image_url: 'https://example.com/image.png' }] }] }), /text-only/);
    await assert.rejects(send('https://api.openai.com/v1/responses', { model: 'gpt-5.4-mini', max_output_tokens: 1024,
      tools: [{ type: 'web_search' }] }), /only function tools/);
    await assert.rejects(send('https://api.openai.com/v1/responses', { model: 'gpt-5.4-mini', max_output_tokens: 1024 }), /Synthetic/);
    assert.equal(attempts, 1);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, 1);
    assert.equal(ledger.reservations[0].cents, 25);
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', false);

    await assert.rejects(send('https://api.openai.com/v1/responses', { model: 'gpt-5.4-mini', max_output_tokens: 1024 }), /Offline.*forbids vendor dispatch/);
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('additional model guards reject media, native paid tools and unbounded requests before dispatch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-model-test-'));
  const previous = globalThis.fetch;
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts += 1;

    return Response.json({});
  };
  installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

  const send = (url: string, body: unknown) => fetch(url, { method: 'POST', body: JSON.stringify(body) });
  const anthropic = 'https://api.anthropic.com/v1/messages';
  const google = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent';

  try {
    await assert.rejects(send(anthropic, { model: 'claude-haiku-4-5-20251001', max_tokens: 1024, tools: [{ type: 'web_search_20250305' }] }));

    for (const source of [
      { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0xLjcK' },
      { type: 'url', url: 'https://example.com/report.pdf' },
    ]) {
      await assert.rejects(send(anthropic, { model: 'claude-haiku-4-5-20251001', max_tokens: 1024,
        messages: [{ role: 'user', content: [{ type: 'document', source }] }] }), /text-only model input/);
    }

    await assert.rejects(send(anthropic, { model: 'claude-haiku-4-5-20251001', max_tokens: 1024, messages: 'x'.repeat(100_001) }));
    await assert.rejects(send(anthropic, { model: 'claude-haiku-4-5-20251001', max_tokens: 10_002 }));
    await assert.rejects(send(google, { generationConfig: { maxOutputTokens: 1024 }, tools: [{ googleSearch: {} }] }));
    await assert.rejects(send(google, { generationConfig: { maxOutputTokens: 1024 }, contents: [{ inlineData: { data: 'image' } }] }));
    await assert.rejects(send(google, { generationConfig: { maxOutputTokens: 8192 } }));
    assert.equal(attempts, 0);
    await send(anthropic, { model: 'claude-haiku-4-5-20251001', max_tokens: 10_001, thinking: { type: 'enabled', budget_tokens: 10000 } });
    await send(google, { generationConfig: { maxOutputTokens: 1024 } });

    assert.equal(attempts, 2);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.reduce((sum: number, item: { cents: number }) => sum + item.cents, 0), 50);
  } finally {
    globalThis.fetch = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('controlled fallback fault is one-shot, exact-URL and never charged as a live Tavily request', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-fallback-test-'));
  const previous = globalThis.fetch;
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts += 1;

    return Response.json({ results: [] });
  };
  installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, 'https://example.com/');

  const send = (url: string) => fetch('https://api.tavily.com/extract', { method: 'POST', body: JSON.stringify({ urls: [url] }) });

  try {
    await send('https://www.iana.org/');

    const failed = await send('https://example.com/');
    const response = await failed.json() as { failed_results: unknown };

    assert.deepEqual(response.failed_results, [{ url: 'https://example.com/', error: 'Injected definite extraction failure' }]);
    await send('https://example.com/');

    assert.equal(attempts, 2);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, 2);
  } finally {
    globalThis.fetch = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('explicit Haiku 5.5 uses the selected adaptive token cap and reserves 25 cents before bounded text dispatch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-haiku-55-control-'));
  const previousFetch = globalThis.fetch;
  const names = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS'];
  const previous = names.map(name => process.env[name]);
  let attempts = 0;
  const nativeFetch: typeof fetch = async () => {
    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, attempts + 1);
    assert.equal(ledger.reservations.at(-1).cents, 25);
    attempts += 1;

    return Response.json({});
  };
  const send = (body: object) => fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify(body) });

  try {
    for (const [index, limit] of [1024, 4096, 16384].entries()) {
      process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = '{"anthropic":"anthropic/claude-haiku-5-5"}';
      process.env.GAIA_WEB_QUALITY_MAX_TOKENS = String(limit);
      globalThis.fetch = nativeFetch;
      installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

      const body = { model: 'claude-haiku-5-5', max_tokens: limit, thinking: { type: 'adaptive' }, messages: '' };

      for (const tokens of [0, -1, limit + 1, ...(limit < 10001 ? [10001] : []), 1.5, String(limit)]) {
        await assert.rejects(send({ ...body, max_tokens: tokens }), /output tokens/);
      }

      await assert.rejects(send({ ...body, model: 'claude-haiku-4-5-20251001' }));
      await assert.rejects(send({ ...body, model: 'claude-haiku-5-5-unknown' }));
      await assert.rejects(send({ ...body, messages: 'x'.repeat(200_000) }), /200000/);
      await assert.rejects(send({ ...body, messages: [{ role: 'user', content: [{ type: 'image', source: {} }] }] }), /text-only/);
      await assert.rejects(send({ ...body, tools: [{ type: 'web_search_20250305' }] }), /custom function tools/);

      if (limit > 4096) {
        await assert.rejects(fetch('https://api.openai.com/v1/responses', { method: 'POST',
          body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 512 }) }), /4096.*Haiku 5.5/);
        await assert.rejects(fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent', {
          method: 'POST', body: JSON.stringify({ generationConfig: { maxOutputTokens: 16384 } }),
        }), /4096.*Haiku 5.5/);
      }

      assert.equal(attempts, index);
      body.messages = 'x'.repeat(200_000 - Buffer.byteLength(JSON.stringify(body), 'utf8'));

      assert.equal(Buffer.byteLength(JSON.stringify(body), 'utf8'), 200_000);
      await send(body);
      body.messages += 'x';

      assert.equal(Buffer.byteLength(JSON.stringify(body), 'utf8'), 200_001);
      await assert.rejects(send(body), /200000 bytes/);
    }

    assert.equal(attempts, 3);

    for (const invalid of ['16385', '16384.0', '1.6384e4', 'NaN']) {
      process.env.GAIA_WEB_QUALITY_MAX_TOKENS = invalid;
      globalThis.fetch = nativeFetch;

      assert.throws(() => installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210'), /token/);
    }

    assert.equal(attempts, 3);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.deepEqual(ledger.reservations.map((item: { cents: number }) => item.cents), [25, 25, 25]);
  } finally {
    globalThis.fetch = previousFetch;
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
    await rm(directory, { recursive: true, force: true });
  }
});

test('Haiku 5.5 input allowance does not extend legacy Haiku or Sonnet and is recorded in its trace', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-model-input-limits-'));
  const previousFetch = globalThis.fetch;
  const previousOverride = process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES;
  let dispatched = 0;
  const nativeFetch: typeof fetch = async () => {
    dispatched++;

    return Response.json({});
  };

  try {
    for (const model of ['claude-haiku-4-5-20251001', 'claude-sonnet-5', 'claude-haiku-5-5']) {
      process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = JSON.stringify({ anthropic: `anthropic/${model}` });
      globalThis.fetch = nativeFetch;

      const fixture = installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true);
      const body = { model, max_tokens: 1024, messages: '' };
      const bytes = model === 'claude-haiku-5-5' ? 200_000 : 90_001;

      body.messages = 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(body)));

      assert.equal(Buffer.byteLength(JSON.stringify(body)), bytes);

      const attempt = fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify(body) });

      if (model === 'claude-haiku-5-5') await (await attempt).text();
      else await assert.rejects(attempt, /90000/);

      assert.deepEqual(await fixture.flushModelTraces(), { complete: true, pending: 0, failed: 0 });
    }

    assert.equal(dispatched, 1);

    const files = await readdir(join(directory, 'model-requests'));
    const trace = JSON.parse(await readFile(join(directory, 'model-requests', files.find(file => !file.includes('.json.'))!), 'utf8'));

    assert.equal(trace.inputLimitBytes, 200_000);
    assert.equal(trace.inputLimitBytes, webAcceptanceModelInputLimit('anthropic/claude-haiku-5-5'));
    assert.equal(Buffer.byteLength(JSON.stringify(trace.body)), 200_000);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.deepEqual(ledger.reservations.map((row: { cents: number }) => row.cents), [25]);
  } finally {
    globalThis.fetch = previousFetch;

    if (previousOverride === undefined) delete process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES;
    else process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = previousOverride;

    await rm(directory, { recursive: true, force: true });
  }
});

test('explicit comparative controls authorize only selected bounded models and reserve before dispatch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-control-guard-'));
  const previousFetch = globalThis.fetch;
  const names = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS'];
  const previous = names.map(name => process.env[name]);
  let attempts = 0;

  globalThis.fetch = async () => {
    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, attempts + 1);
    assert.equal(ledger.reservations.at(-1).cents, attempts < 2 ? 50 : 25);
    attempts += 1;

    return Response.json({});
  };

  const send = (url: string, body: unknown) => fetch(url, { method: 'POST', body: JSON.stringify(body) });
  const anthropic = 'https://api.anthropic.com/v1/messages';
  const google = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';

  try {
    process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = '{"anthropic":"anthropic/claude-sonnet-5","google":"google/gemini-4-carbon"}';
    process.env.GAIA_WEB_QUALITY_MAX_TOKENS = '4096';
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');
    // Configuration is captured at installation, not changed mid-dispatch.
    delete process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES;
    delete process.env.GAIA_WEB_QUALITY_MAX_TOKENS;

    await assert.rejects(send(anthropic, { model: 'claude-haiku-4-5-20251001', max_tokens: 1024 }));
    await assert.rejects(send(anthropic, { model: 'claude-opus-5', max_tokens: 1024 }));
    await assert.rejects(send(anthropic, { model: 'claude-sonnet-5', max_tokens: 4097 }));
    await assert.rejects(send(google, { generationConfig: { maxOutputTokens: 4097 } }));

    for (const [url, body] of [[anthropic, { model: 'claude-sonnet-5', max_tokens: 4096, messages: 'x'.repeat(90000) }],
    [google, { generationConfig: { maxOutputTokens: 4096 }, contents: 'x'.repeat(90000) }]] as const) {
      await assert.rejects(send(url, body), /90000/);
    }

    await assert.rejects(send(anthropic, { model: 'claude-sonnet-5', max_tokens: 4096,
      tools: [{ type: 'web_search_20250305' }] }));
    await assert.rejects(send(google, { generationConfig: { maxOutputTokens: 4096 }, contents: [{ inlineData: {} }] }));
    assert.equal(attempts, 0);

    const largeBody = { model: 'claude-sonnet-5', max_tokens: 4096, messages: '' };

    largeBody.messages = 'x'.repeat(90000 - Buffer.byteLength(JSON.stringify(largeBody), 'utf8'));

    assert.equal(Buffer.byteLength(JSON.stringify(largeBody), 'utf8'), 90000);
    await send(anthropic, largeBody);
    await send(google, { generationConfig: { maxOutputTokens: 4096 }, contents: 'x'.repeat(45001) });
    await send('https://api.openai.com/v1/responses', { model: 'gpt-5.4-mini', max_output_tokens: 4096 });

    assert.equal(attempts, 3);
  } finally {
    globalThis.fetch = previousFetch;
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
    await rm(directory, { recursive: true, force: true });
  }
});

test('explicit 50-cent model reservations preserve old rows, consume the ceiling and reject invalid costs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-large-model-budget-'));

  try {
    const reservations = Array.from({ length: 78 }, () => ({ kind: 'model', cents: 25, at: 'earlier' }));

    await writeFile(join(directory, 'budget.json'), JSON.stringify({ version: 1, ceilingCents: 2000, reservations }));
    await reserveWebAcceptanceRequest(directory, 'model', 2000, 50);

    const text = await readFile(join(directory, 'budget.json'), 'utf8');
    const ledger = JSON.parse(text);

    assert.deepEqual(ledger.reservations.slice(0, reservations.length), reservations);
    assert.equal(ledger.reservations.at(-1).cents, 50);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 2000), /ceiling exhausted/);

    for (const cents of [0, -1, 5, 49, 51, 25.5, Number.NaN]) {
      await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 2000, cents), /Invalid.*cost/);
    }

    for (const kind of ['search', 'extract'] as const) {
      await assert.rejects(reserveWebAcceptanceRequest(directory, kind, 2000, 50), /Invalid.*cost/);
    }

    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), text);

    for (const reservation of [{ kind: 'search', cents: 50, at: 'invalid' }, { kind: 'model', cents: 49, at: 'invalid' }]) {
      const invalid = JSON.stringify({ version: 1, ceilingCents: 2000, reservations: [reservation] });

      await writeFile(join(directory, 'budget.json'), invalid);

      await assert.rejects(reserveWebAcceptanceRequest(directory, 'search', 2000), /Invalid web acceptance reservation/);
      assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), invalid);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('strong model reservations use exact UTF-8 byte boundaries without refunding prior 50-cent rows', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-model-cost-boundary-'));
  const previousFetch = globalThis.fetch;
  const names = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS'];
  const previous = names.map(name => process.env[name]);
  const earlier = { kind: 'model', cents: 50, at: 'earlier' };
  const expected = [25, 50, 50, 25, 50, 50];
  let attempts = 0;

  globalThis.fetch = async () => {
    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.deepEqual(ledger.reservations[0], earlier);
    assert.equal(ledger.reservations.length, attempts + 2);
    assert.equal(ledger.reservations.at(-1).cents, expected[attempts]);
    attempts += 1;

    return Response.json({});
  };

  try {
    await writeFile(join(directory, 'budget.json'), JSON.stringify({ version: 1, ceilingCents: 2000, reservations: [earlier] }));
    process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = '{"anthropic":"anthropic/claude-sonnet-5","google":"google/gemini-4-carbon"}';
    process.env.GAIA_WEB_QUALITY_MAX_TOKENS = '4096';
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

    for (const provider of ['anthropic', 'google']) {
      for (const bytes of [45000, 45001, 90000]) {
        const body = provider === 'anthropic'
          ? { model: 'claude-sonnet-5', max_tokens: 4096, messages: '' }
          : { generationConfig: { maxOutputTokens: 4096 }, contents: '' };
        const field = provider === 'anthropic' ? 'messages' : 'contents';

        Reflect.set(body, field, '€');
        Reflect.set(body, field, '€' + 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(body), 'utf8')));

        assert.equal(Buffer.byteLength(JSON.stringify(body), 'utf8'), bytes);

        const url = provider === 'anthropic' ? 'https://api.anthropic.com/v1/messages'
          : 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent';

        await fetch(url, { method: 'POST', body: JSON.stringify(body) });
      }
    }

    assert.equal(attempts, expected.length);
  } finally {
    globalThis.fetch = previousFetch;
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
    await rm(directory, { recursive: true, force: true });
  }
});

test('explicit final 33470 ceiling preserves exhausted 32970 mixed-cost accounting without default authorization', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-mixed-extension-'));
  const previous = process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

  delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

  try {
    const carryForward = { cents: 13970, at: '2026-10-21T12:00:00.000Z', reason: 'Prior allowance', sourceSha256: 'a'.repeat(64) };
    const reservations = [...Array.from({ length: 379 }, () => ({ kind: 'model', cents: 50, at: 'earlier' })),
    ...Array.from({ length: 2 }, () => ({ kind: 'model', cents: 25, at: 'earlier' }))];
    const prior = JSON.stringify({ version: 1, ceilingCents: 32970, carryForward, reservations });

    await writeFile(join(directory, 'budget.json'), prior);

    await assert.rejects(reserveWebAcceptanceRequest(directory, 'model'), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 32970, 50), /ceiling exhausted/);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 96971, 50), /Invalid explicitly authorized acceptance ceiling/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), prior);
    await reserveWebAcceptanceRequest(directory, 'model', 33470, 50);

    const current = await readFile(join(directory, 'budget.json'), 'utf8');
    const ledger = JSON.parse(current);

    assert.equal(ledger.ceilingCents, 33470);
    assert.deepEqual(ledger.carryForward, carryForward);
    assert.deepEqual(ledger.reservations.slice(0, reservations.length), reservations);
    assert.equal(ledger.reservations.length, reservations.length + 1);
    assert.equal(ledger.reservations.at(-1).cents, 50);
    assert.equal(ledger.carryForward.cents + ledger.reservations.reduce((sum: number, item: { cents: number }) => sum + item.cents, 0), 33020);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'search'), /ceiling exhausted/);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), current);
  } finally {
    if (previous === undefined) delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;
    else process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS = previous;

    await rm(directory, { recursive: true, force: true });
  }
});

for (const [priorCeiling, ceiling, count] of [[33470, 34470, 390], [34470, 35470, 410], [35470, 35970, 430], [35970, 37970, 440], [37970, 39970, 480], [39970, 41970, 520], [41970, 43970, 560], [43970, 45970, 600], [45970, 49970, 640], [49970, 50470, 720], [50470, 52470, 730], [52470, 54470, 770], [54470, 58470, 810], [58470, 60470, 890], [60470, 61470, 930], [61470, 62470, 950], [62470, 64470, 970], [64470, 68470, 1010], [68470, 72470, 1090], [72470, 73470, 1170], [72470, 76470, 1170], [76470, 79470, 1250], [79470, 84970, 1310], [84970, 87970, 1420], [87970, 92970, 1480], [92970, 96970, 1580]]) {
  test(`explicit ${ceiling} revision controls preserve the full prior allowance and reservations`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-web-budget-revision-extension-'));
    const previous = process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

    delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;

    try {
      const carryForward = { cents: 13970, at: '2026-10-21T12:00:00.000Z', reason: 'Prior allowance', sourceSha256: 'a'.repeat(64) };
      const reservations = Array.from({ length: count }, () => ({ kind: 'model', cents: 50, at: 'earlier' }));
      const prior = JSON.stringify({ version: 1, ceilingCents: priorCeiling, carryForward, reservations });

      await writeFile(join(directory, 'budget.json'), prior);

      await assert.rejects(reserveWebAcceptanceRequest(directory, 'model'), /ceiling exhausted/);
      await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', priorCeiling, 50), /ceiling exhausted/);
      await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 96971, 50), /Invalid explicitly authorized acceptance ceiling/);
      assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), prior);

      await reserveWebAcceptanceRequest(directory, 'model', ceiling, 50);

      const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

      assert.equal(ledger.ceilingCents, ceiling);
      assert.deepEqual(ledger.carryForward, carryForward);
      assert.deepEqual(ledger.reservations.slice(0, reservations.length), reservations);
      assert.equal(ledger.reservations.length, reservations.length + 1);
      assert.equal(ledger.carryForward.cents + ledger.reservations.reduce((sum: number, item: { cents: number }) => sum + item.cents, 0), priorCeiling + 50);
      await assert.rejects(reserveWebAcceptanceRequest(directory, 'search'), /ceiling exhausted/);
    } finally {
      if (previous === undefined) delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;
      else process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS = previous;

      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('75-cent model reservations preserve legacy costs and fail closed at exhaustion', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-sol-cache-budget-'));

  try {
    const prior = [{ kind: 'model', cents: 25, at: 'earlier' }, { kind: 'model', cents: 50, at: 'earlier' }];
    const carryForward = { cents: 1850, at: '2026-10-24T00:00:00.000Z', reason: 'Prior allowance', sourceSha256: 'a'.repeat(64) };

    await writeFile(join(directory, 'budget.json'), JSON.stringify({ version: 1, ceilingCents: 2000, carryForward, reservations: prior }));
    await reserveWebAcceptanceRequest(directory, 'model', 2000, 75);

    const bytes = await readFile(join(directory, 'budget.json'), 'utf8');
    const ledger = JSON.parse(bytes);

    assert.deepEqual(ledger.carryForward, carryForward);
    assert.deepEqual(ledger.reservations.slice(0, prior.length), prior);
    assert.equal(ledger.reservations.at(-1).cents, 75);
    await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 2000, 75), /ceiling exhausted/);

    for (const kind of ['search', 'extract'] as const) {
      await assert.rejects(reserveWebAcceptanceRequest(directory, kind, 2000, 75), /Invalid.*cost/);
    }

    for (const cents of [74, 76, 75.5]) {
      await assert.rejects(reserveWebAcceptanceRequest(directory, 'model', 2000, cents), /Invalid.*cost/);
    }

    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), bytes);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Sol implicit cache writes reserve conservative byte tiers and reject explicit cache or premium pricing before dispatch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-sol-cache-pricing-'));
  const previousFetch = globalThis.fetch;
  const names = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS',
    'GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT', 'GAIA_WEB_QUALITY_AUDIT_VERIFIER'];
  const previous = names.map(name => process.env[name]);
  const expected = [25, 50, 50, 75, 75, 50, 50, 75, 75];
  let attempts = 0;

  globalThis.fetch = async () => {
    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, attempts + 1);
    assert.equal(ledger.reservations.at(-1).cents, expected[attempts++]);

    return Response.json({});
  };

  const send = (body: object) => fetch('https://api.openai.com/v1/responses', { method: 'POST', body: JSON.stringify(body) });

  try {
    process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = '{"openai":"openai/gpt-6.1-sol"}';
    process.env.GAIA_WEB_QUALITY_MAX_TOKENS = '4096';
    process.env.GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT = 'low';
    process.env.GAIA_WEB_QUALITY_AUDIT_VERIFIER = '{"model":"openai/gpt-6.1-sol","maxTokens":8192,"reasoningEffort":"high"}';
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

    for (const tokens of [4096, 8192]) {
      const base = { model: 'gpt-6.1-sol', max_output_tokens: tokens, reasoning: { effort: tokens === 8192 ? 'high' : 'low' }, input: '' };

      if (tokens === 8192) Object.assign(base, { text: { format: { type: 'json_schema', name: 'web_answer_audit' } }, tools: [] });

      for (const extra of [{ prompt_cache_options: { mode: 'implicit', ttl: '12h' } },
      { prompt_cache_options: { mode: 'explicit' } }, { prompt_cache_breakpoint: { ttl: '12h' } },
      { input: [{ role: 'user', content: [{ type: 'input_text', text: 'Generated', prompt_cache_breakpoint: {} }] }] },
      { service_tier: 'fast' }, { service_tier: 'ultrafast' }, { service_tier: 'auto' }]) {
        await assert.rejects(send({ ...base, ...extra }));
      }

      const ledgerBefore = attempts ? await readFile(join(directory, 'budget.json'), 'utf8') : null;

      await assert.rejects(send({ ...base, input: 'x'.repeat(200_000) }));

      if (ledgerBefore) assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), ledgerBefore);
      else assert.deepEqual(await readdir(directory), []);

      for (const bytes of tokens === 8192 ? [80000, 160000, 160001, 200000] : [80000, 80001, 160000, 160001, 200000]) {
        const body = { ...base, service_tier: 'default', prompt_cache_key: 'ordinary', input: '€' };

        body.input += 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(body), 'utf8'));

        assert.equal(Buffer.byteLength(JSON.stringify(body), 'utf8'), bytes);
        await send(body);
      }
    }

    assert.equal(attempts, expected.length);
  } finally {
    globalThis.fetch = previousFetch;
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
    await rm(directory, { recursive: true, force: true });
  }
});

test('Sol live controls require explicit selection and bounded request text before dispatch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-sol-control-'));
  const previousFetch = globalThis.fetch;
  const controlNames = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_CONTROL_REASONING_EFFORT', 'GAIA_WEB_QUALITY_REASONING_EFFORT'];
  const previousControls = controlNames.map(name => process.env[name]);
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts += 1;

    return Response.json({});
  };

  const send = (body: object) => fetch('https://api.openai.com/v1/responses', { method: 'POST', body: JSON.stringify(body) });

  try {
    for (const name of controlNames) delete process.env[name];

    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

    await assert.rejects(send({ model: 'gpt-6.1-sol', max_output_tokens: 1024 }));
    assert.equal(attempts, 0);

    process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = '{"openai":"openai/gpt-6.1-sol"}';
    globalThis.fetch = async () => {
      attempts += 1;

      return Response.json({});
    };

    assert.throws(() => installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210'), /Sol.*explicit.*reasoning/);
    assert.equal(attempts, 0);
    assert.deepEqual(await readdir(directory), []);
    process.env.GAIA_WEB_QUALITY_REASONING_EFFORT = 'low';
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

    await assert.rejects(send({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }));
    await assert.rejects(send({ model: 'gpt-6.1-sol', max_output_tokens: 1024, input: 'x'.repeat(200_000) }));
    assert.equal(attempts, 0);
    await send({ model: 'gpt-6.1-sol', max_output_tokens: 1024, input: 'Bounded generated acceptance text.' });

    assert.equal(attempts, 1);

    const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(ledger.reservations.length, 1);
    assert.equal(ledger.reservations[0].cents, 25);
    await send({ model: 'gpt-6.1-sol', max_output_tokens: 1024, input: 'x'.repeat(95_000) });

    const extended = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

    assert.equal(attempts, 2);
    assert.equal(extended.reservations.length, 2);
    assert.deepEqual(extended.reservations.map((item: { cents: number }) => item.cents), [25, 50]);
  } finally {
    globalThis.fetch = previousFetch;

    for (const [index, name] of controlNames.entries()) {
      if (previousControls[index] === undefined) delete process.env[name];
      else process.env[name] = previousControls[index];
    }

    await rm(directory, { recursive: true, force: true });
  }
});

test('stronger models and token limits require explicit valid controls before any reservation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-control-default-'));
  const previousFetch = globalThis.fetch;
  const names = ['GAIA_WEB_QUALITY_MODEL_OVERRIDES', 'GAIA_WEB_QUALITY_MAX_TOKENS'];
  const previous = names.map(name => process.env[name]);
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts += 1;

    return Response.json({});
  };

  const send = (url: string, body: unknown) => fetch(url, { method: 'POST', body: JSON.stringify(body) });

  try {
    names.forEach(name => delete process.env[name]);
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210');

    await assert.rejects(send('https://api.anthropic.com/v1/messages', { model: 'claude-sonnet-5', max_tokens: 1024 }));
    await assert.rejects(send('https://api.anthropic.com/v1/messages', { model: 'claude-haiku-5-5', max_tokens: 1024 }));
    await assert.rejects(send('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent',
      { generationConfig: { maxOutputTokens: 1024 } }));
    await assert.rejects(send('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
      { generationConfig: { maxOutputTokens: 4096 } }));

    for (const value of ['{"anthropic":"anthropic/unknown"}', '{"google":"google/gemini-4-carbon-preview"}', '{"openai":"openai/gpt-5.4"}']) {
      process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES = value;
      assert.throws(() => installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210'), /model/);
    }

    delete process.env.GAIA_WEB_QUALITY_MODEL_OVERRIDES;
    process.env.GAIA_WEB_QUALITY_MAX_TOKENS = '4097';

    assert.throws(() => installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210'), /token/);
    assert.equal(attempts, 0);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    globalThis.fetch = previousFetch;
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
    await rm(directory, { recursive: true, force: true });
  }
});
