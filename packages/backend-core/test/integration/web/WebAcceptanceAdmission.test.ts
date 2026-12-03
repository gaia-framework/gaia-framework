import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { it as test } from 'mocha';
import { installWebAcceptanceFetch } from '../../acceptance/web/support/transport/WebAcceptanceFetch.ts';
import { isWebAcceptanceAdmissionRejection, isWebAcceptanceRequestLimitRejection, webAcceptanceCaseOutcome,
  type WebAcceptanceAdmissionRejection, type WebAcceptanceRequestLimitRejection } from '../../acceptance/web/support/budget/WebAcceptanceAdmission.ts';

const inputLimit: WebAcceptanceRequestLimitRejection = { type: 'web_acceptance_request_limit_rejected', phase: 'pre_dispatch',
  kind: 'model', reason: 'input_limit', actualBytes: 200_001, maxBytes: 200_000, reservationAttempted: false };

test('redacted admission fields are order-independent and reject missing, substituted or inherited fields', () => {
  const budget: WebAcceptanceAdmissionRejection = { type: 'web_acceptance_admission_rejected', phase: 'pre_dispatch',
    kind: 'model', cents: 25, reason: 'ceiling_exhausted' };

  for (const [event, validate] of [[budget, isWebAcceptanceAdmissionRejection],
    [inputLimit, isWebAcceptanceRequestLimitRejection]] as const) {
    const entries = Object.entries(event);

    assert(validate(Object.fromEntries([...entries].reverse())));

    for (const [field] of entries) {
      const missing = Object.fromEntries(entries.filter(([name]) => name !== field));

      assert(!validate(missing));
      assert(!validate({ ...missing, [field + ',private']: event[field as keyof typeof event] }));
      assert(!validate(Object.assign(Object.create({ [field]: event[field as keyof typeof event] }), missing)));
    }
  }
});

test('request-limit diagnostics are distinct, exact redacted events and do not stop unrelated later cases', () => {
  assert(isWebAcceptanceRequestLimitRejection(inputLimit));
  assert(!isWebAcceptanceAdmissionRejection(inputLimit));

  for (const invalid of [null, [], 'Web acceptance request body exceeds 200000 bytes', { ...inputLimit, phase: 'post_dispatch' },
    { ...inputLimit, reservationAttempted: true }, { ...inputLimit, maxBytes: 300_000 }, { ...inputLimit, actualBytes: 200_000 },
    { ...inputLimit, actualBytes: 200_001.5 }, { ...inputLimit, actualBytes: Number.MAX_SAFE_INTEGER + 1 },
    { ...inputLimit, actualBytes: '200001' }, { ...inputLimit, cents: 25 }, { ...inputLimit, reason: 'provider_unavailable' },
    { ...inputLimit, kind: 'search' }, { ...inputLimit, body: 'PRIVATE' }]) assert(!isWebAcceptanceRequestLimitRejection(invalid));

  const report = webAcceptanceCaseOutcome(['Run failed: provider_unavailable'], false, [], [inputLimit]);

  assert.equal(report.qualificationFailure, 'harness_request_limit');
  assert.equal(report.status, 'failed');
  assert.equal(report.stopSuite, false);
  assert.equal(report.errors[0], 'Run failed: provider_unavailable');
  assert.deepEqual(report.requestLimitRejections, [inputLimit]);
  assert.equal(webAcceptanceCaseOutcome([], false, [], []).status, 'passed');
  assert.equal(webAcceptanceCaseOutcome([], true, [], [inputLimit]).stopSuite, true);

  const budget: WebAcceptanceAdmissionRejection = { type: 'web_acceptance_admission_rejected', phase: 'pre_dispatch',
    kind: 'model', cents: 25, reason: 'ceiling_exhausted' };
  const both = webAcceptanceCaseOutcome([], false, [budget], [inputLimit]);

  assert.equal(both.qualificationFailure, 'harness_budget_admission');
  assert.equal(both.stopSuite, true);
  assert.deepEqual(both.requestLimitRejections, [inputLimit]);
});

test('oversized known-model input reports before parsing, reservation or dispatch; unknown hosts gain no diagnostics', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-input-limit-'));
  const previousFetch = globalThis.fetch;
  const previousError = console.error;
  const messages: string[] = [];
  let dispatched = 0;

  globalThis.fetch = async () => {
    dispatched++;

    throw Error('External dispatch forbidden');
  };
  console.error = (...values: unknown[]) => { messages.push(values.map(String).join(' ')); };

  try {
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true);

    const oversized = 'PRIVATE_NOT_JSON' + 'x'.repeat(200_001 - 'PRIVATE_NOT_JSON'.length);

    await assert.rejects(fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: oversized }), /200000 bytes/);
    assert.deepEqual(messages, [`WEB_ACCEPTANCE_REQUEST_LIMIT ${JSON.stringify(inputLimit)}`]);
    await assert.rejects(fetch('https://unknown.example/v1/messages', { method: 'POST', body: oversized }), /200000 bytes/);
    assert.equal(messages.length, 1);
    assert.equal(dispatched, 0);
    assert.deepEqual(await readdir(directory), []);
    assert(!messages.join('').includes('PRIVATE'));
  } finally {
    globalThis.fetch = previousFetch;
    console.error = previousError;
    await rm(directory, { recursive: true, force: true });
  }
});

test('zero-paid replay retains typed input-limit contamination without reclassifying old generic failures', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-input-limit-replay-'));
  const output = join(directory, 'replay.json');
  const base = { scenario: { id: 'input-limit-fixture', prompt: 'Owned offline fixture' }, repetition: 1,
    result: { status: 'failed', errorCode: 'provider_unavailable' },
    evidence: { invocations: [], attempts: [], operations: [], captures: [], reads: [] }, errors: ['Run failed: provider_unavailable'] };

  try {
    await writeFile(join(directory, 'typed.json'), JSON.stringify({ ...base, inputLimitBytes: 200_000, requestLimitRejections: [inputLimit] }));
    await writeFile(join(directory, 'historical.json'), JSON.stringify(base));

    const script = fileURLToPath(new URL('../../acceptance/web/WebQualityLive.acceptance.ts', import.meta.url));

    await assert.rejects(promisify(execFile)(process.execPath, [script], { timeout: 15_000,
      env: { ...process.env, GAIA_WEB_QUALITY_REPLAY: directory, GAIA_WEB_QUALITY_REPLAY_OUTPUT: output } }));

    const reports = JSON.parse(await readFile(output, 'utf8'));
    const typed = reports.find((report: { file: string }) => report.file.endsWith('typed.json'));
    const historical = reports.find((report: { file: string }) => report.file.endsWith('historical.json'));

    assert.equal(typed.qualificationFailure, 'harness_request_limit');
    assert.deepEqual(typed.requestLimitRejections, [inputLimit]);
    assert.equal(typed.inputLimitBytes, 200_000);
    assert(typed.replayErrors.some((error: string) => error.includes('before reservation or dispatch')));
    assert(!historical.qualificationFailure);
    assert(!historical.requestLimitRejections);
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'historical.json'), 'utf8')), base);

    const priorOutput = await readFile(output, 'utf8');
    const forged = join(directory, 'forged.json');

    await writeFile(forged, JSON.stringify({ ...base, requestLimitRejections: [{ ...inputLimit, phase: 'post_dispatch' }] }));

    await assert.rejects(promisify(execFile)(process.execPath, [script], { timeout: 15_000,
      env: { ...process.env, GAIA_WEB_QUALITY_REPLAY: forged, GAIA_WEB_QUALITY_REPLAY_OUTPUT: output } }),
      error => String(error).includes('Invalid saved request-limit diagnostics'));
    assert.equal(await readFile(output, 'utf8'), priorOutput);
  } finally { await rm(directory, { recursive: true, force: true }); }
}).timeout(20_000);

test('worker IPC retains input-limit rejection without any budget reservation even after log truncation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-input-limit-ipc-'));
  const fixture = fileURLToPath(new URL('../../acceptance/web/support/budget/WebAcceptanceAdmission.fixture.ts', import.meta.url));
  const child = fork(fixture, [directory, 'input-limit'], { execArgv: [], windowsHide: true, silent: true });
  const messages: unknown[] = [];
  let logs = '';

  child.on('message', message => messages.push(message));
  child.stderr?.on('data', data => { logs = (logs + String(data)).slice(-6000); });

  try {
    const code = await new Promise<number | null>((done, reject) => {
      child.once('error', reject);
      child.once('exit', done);
    });

    assert.equal(code, 0);
    assert.deepEqual(messages, [inputLimit, { type: 'fixture_terminal', errorCode: 'provider_unavailable', dispatched: 0 }]);
    assert(!logs.includes('WEB_ACCEPTANCE_REQUEST_LIMIT'));
    assert.deepEqual(await readdir(directory), []);
  } finally {
    if (child.exitCode === null) child.kill();

    await rm(directory, { recursive: true, force: true });
  }
}).timeout(10_000);

test('exhausted admission records a redacted pre-dispatch marker without fetch, trace, or ledger changes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-admission-'));
  const previousFetch = globalThis.fetch;
  const previousError = console.error;
  const previousCeiling = process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;
  const messages: string[] = [];
  let dispatched = 0;
  const ledger = JSON.stringify({ version: 1, ceilingCents: 2000,
    carryForward: { cents: 1970, at: '2026-10-23T00:00:00.000Z', reason: 'Retained unknown charge', sourceSha256: 'a'.repeat(64) },
    reservations: [{ kind: 'model', cents: 25, at: '2026-10-23T00:00:00.000Z' }] });

  await writeFile(join(directory, 'budget.json'), ledger);
  globalThis.fetch = async () => {
    dispatched++;

    return Response.json({});
  };
  console.error = (...values: unknown[]) => { messages.push(values.map(String).join(' ')); };
  process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS = '2000';

  try {
    installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true);

    const attemptedCases: string[] = [];
    const reports: ReturnType<typeof webAcceptanceCaseOutcome>[] = [];

    for (const id of ['first', 'later-one', 'later-two', 'later-three']) {
      attemptedCases.push(id);

      const cursor = messages.length;
      const errors: string[] = [];

      try {
        await fetch('https://api.openai.com/v1/responses?key=PRIVATE_QUERY', {
          method: 'POST', headers: { authorization: 'Bearer PRIVATE_HEADER' },
          body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024, input: 'PRIVATE_MODEL_INPUT' }),
        });
        assert.fail('Exhausted admission must throw');
      } catch (error) {
        assert.match(String(error), /reservation ceiling exhausted/);
        // The provider adapter retains this generic Run failure, not the admission cause.
        errors.push('Run failed: provider_unavailable');
      }

      const admissions = messages.slice(cursor).map(message => JSON.parse(message.slice('WEB_ACCEPTANCE_ADMISSION '.length)));

      assert(admissions.every(isWebAcceptanceAdmissionRejection));

      const report = webAcceptanceCaseOutcome(errors, false, admissions);

      reports.push(report);

      if (report.stopSuite) break;
    }

    assert.deepEqual(attemptedCases, ['first'], 'Later cases must not attempt more rejected requests');
    assert.equal(reports[0].qualificationFailure, 'harness_budget_admission');
    assert.equal(reports[0].status, 'failed');
    assert.equal(reports[0].errors[0], 'Run failed: provider_unavailable', 'Keep the original wrapped error');
    assert.equal(dispatched, 0);
    assert.deepEqual(await readdir(directory), ['budget.json']);
    assert.equal(await readFile(join(directory, 'budget.json'), 'utf8'), ledger);
    assert.equal(messages.length, 1, 'Reservation rejection must survive provider error wrapping');
    assert.equal(messages[0], 'WEB_ACCEPTANCE_ADMISSION {"type":"web_acceptance_admission_rejected","phase":"pre_dispatch","kind":"model","cents":25,"reason":"ceiling_exhausted"}');
    assert(!messages.join('').includes('PRIVATE'));
  } finally {
    globalThis.fetch = previousFetch;
    console.error = previousError;

    if (previousCeiling === undefined) delete process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS;
    else process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS = previousCeiling;

    await rm(directory, { recursive: true, force: true });
  }
});

test('typed admission cursors exclude prior failures and do not classify arbitrary provider diagnostics', () => {
  const event: WebAcceptanceAdmissionRejection = { type: 'web_acceptance_admission_rejected', phase: 'pre_dispatch',
    kind: 'model', cents: 25, reason: 'ceiling_exhausted' };
  const admissions = [event];
  const cursor = admissions.length;

  assert.deepEqual(webAcceptanceCaseOutcome(['Run failed: provider_unavailable'], false, admissions.slice(cursor)), {
    status: 'failed', errors: ['Run failed: provider_unavailable'], stopSuite: false,
  });
  assert.equal(webAcceptanceCaseOutcome([], true, []).stopSuite, true, 'Unsafe cancellation still stops the suite');
  assert.deepEqual(webAcceptanceCaseOutcome([], false, []), { status: 'passed', errors: [], stopSuite: false });

  for (const invalid of ['Web acceptance reservation ceiling exhausted', { ...event, phase: 'post_dispatch' },
    { ...event, cents: 5 }, { ...event, kind: 'unknown' }, { ...event, reason: 'provider_unavailable' },
    { ...event, body: 'PRIVATE' }, { ...event, cents: '25' }, null, []]) {
    assert.equal(isWebAcceptanceAdmissionRejection(invalid), false);
  }

  assert.equal(isWebAcceptanceAdmissionRejection(event), true);
  assert.equal(isWebAcceptanceAdmissionRejection({ ...event, kind: 'extract', cents: 5 }), true);
  assert.equal(isWebAcceptanceAdmissionRejection({ ...event, kind: 'model', cents: 50 }), true);
  assert.equal(isWebAcceptanceAdmissionRejection({ ...event, kind: 'model', cents: 75 }), true);
  assert.equal(isWebAcceptanceAdmissionRejection({ ...event, kind: 'search', cents: 75 }), false);
  assert.equal(isWebAcceptanceAdmissionRejection({ ...event, kind: 'extract', cents: 75 }), false);
  assert.equal(isWebAcceptanceAdmissionRejection({ ...event, kind: 'model', cents: 76 }), false);
});

test('worker IPC retains the admission event before a wrapped terminal failure independently of diagnostic log truncation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-web-admission-ipc-'));

  await writeFile(join(directory, 'budget.json'), JSON.stringify({ version: 1, ceilingCents: 2000,
    reservations: Array.from({ length: 80 }, () => ({ kind: 'model', cents: 25, at: '2026-10-23T00:00:00.000Z' })) }));

  const fixture = fileURLToPath(new URL('../../acceptance/web/support/budget/WebAcceptanceAdmission.fixture.ts', import.meta.url));
  const child = fork(fixture, [directory], { execArgv: [], windowsHide: true, silent: true,
    env: { ...process.env, GAIA_WEB_ACCEPTANCE_CEILING_CENTS: '2000' } });
  const admissions: WebAcceptanceAdmissionRejection[] = [];
  const messages: unknown[] = [];
  let logs = '';
  let terminalOutcome: ReturnType<typeof webAcceptanceCaseOutcome> | undefined;

  child.stderr?.on('data', data => { logs = (logs + String(data)).slice(-6000); });
  child.on('message', message => {
    messages.push(message);

    if (isWebAcceptanceAdmissionRejection(message)) admissions.push(message);
    else terminalOutcome = webAcceptanceCaseOutcome(['Run failed: provider_unavailable'], false, admissions.slice());
  });

  try {
    const code = await new Promise<number | null>((done, reject) => {
      child.once('error', reject);
      child.once('exit', done);
    });

    assert.equal(code, 0);
    assert.equal(admissions.length, 1);
    assert.deepEqual(messages[1], { type: 'fixture_terminal', errorCode: 'provider_unavailable', dispatched: 0 });
    assert.equal(terminalOutcome?.qualificationFailure, 'harness_budget_admission');
    assert.equal(terminalOutcome?.stopSuite, true);
    assert.equal(logs.length, 6000);
    assert(!logs.includes('WEB_ACCEPTANCE_ADMISSION'), 'The typed marker survives truncation of its stderr copy');
    assert.deepEqual(await readdir(directory), ['budget.json']);
  } finally {
    if (child.exitCode === null) child.kill();

    await rm(directory, { recursive: true, force: true });
  }
}).timeout(10_000);

for (const failure of ['http-402', 'uncertain-network'] as const) {
  test(`dispatched ${failure} stays a provider failure and retains its reservation`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-web-dispatched-'));
    const previousFetch = globalThis.fetch;
    const previousError = console.error;
    const messages: unknown[] = [];
    let dispatched = 0;

    globalThis.fetch = async () => {
      dispatched++;

      if (failure === 'uncertain-network') throw new Error('Simulated uncertain dispatched outcome');

      return new Response('Provider refused request', { status: 402 });
    };
    console.error = (...values: unknown[]) => { messages.push(values); };

    try {
      const fixture = installWebAcceptanceFetch(directory, 'http://127.0.0.1:43210', true, undefined, true);
      const request = fetch('https://api.openai.com/v1/responses', { method: 'POST',
        body: JSON.stringify({ model: 'gpt-5.4-mini', max_output_tokens: 1024 }) });

      if (failure === 'uncertain-network') await assert.rejects(request, /uncertain dispatched outcome/);
      else {
        const response = await request;

        assert.equal(response.status, 402);
        assert.equal(await response.text(), 'Provider refused request');
      }

      assert.equal(dispatched, 1);
      assert.deepEqual(messages, []);

      const ledger = JSON.parse(await readFile(join(directory, 'budget.json'), 'utf8'));

      assert.equal(ledger.reservations.length, 1);
      assert.equal(ledger.reservations[0].cents, 25);
      assert.deepEqual(await fixture.flushModelTraces(), { complete: true, pending: 0, failed: 0 });

      const traces = await readdir(join(directory, 'model-requests'));

      assert.equal(traces.filter(path => !path.includes('.json.')).length, 1);
      assert.equal(webAcceptanceCaseOutcome(['Run failed: provider_unavailable'], false, []).stopSuite, false);
    } finally {
      globalThis.fetch = previousFetch;
      console.error = previousError;
      await rm(directory, { recursive: true, force: true });
    }
  });
}
