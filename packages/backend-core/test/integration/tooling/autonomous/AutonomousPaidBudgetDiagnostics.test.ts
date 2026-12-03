import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AutonomousPaidBudget, AUTONOMOUS_PORTABLE_BUDGET_LIMITS, AUTONOMOUS_SOAK_BUDGET_LIMITS, type AutonomousPaidBudgetLimits } from '../../../acceptance/runs/AutonomousPaidBudget.ts';

describe('Autonomous private failure evidence', () => {
  let directory: string;
  let file: string;
  let diagnosticFile: string;
  const secret = 'private-test-api-key';
  const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
  const create = () => new AutonomousPaidBudget(file, undefined, { file: diagnosticFile, secrets: [secret] });
  const sse = (body: string) => new Response(body, {
    headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req_test' },
  });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-private-diagnostics-'));
    file = join(directory, 'budget.json');
    diagnosticFile = join(directory, 'private', 'errors.json');
    await writeFile(file, JSON.stringify({
      requests: 0,
      compactions: 0,
      inputBytes: 0,
      reservedOutputTokens: 0,
      inputTokens: 0,
      outputTokens: 0
    }));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('retains HTTP 200 SSE error details without retaining output, tool arguments or credentials', async () => {
    const budget = create();

    await budget.reserve('request', false);
    budget.capture(sse(`data: {"type":"response.output_text.delta","delta":"private-output"}\n\n`
      + `event: error\r\ndata: {"type":"error","code":"server_error","message":"Failed ${secret}","arguments":"private-tool-args","reasoning":"private-reasoning"}\r\n\r\n`));
    await budget.drain();
    const diagnostics = await read(diagnosticFile);

    assert.equal(diagnostics[0].kind, 'provider_terminal_error');
    assert.equal(diagnostics[0].code, 'server_error');
    assert.equal(diagnostics[0].requestId, 'req_test');
    assert.equal(diagnostics[0].message, 'Failed [redacted]');
    const serialized = JSON.stringify(diagnostics);

    for (const excluded of [secret, 'private-output', 'private-tool-args', 'private-reasoning'])
      assert(!serialized.includes(excluded));

    const ledger = await read(file);

    assert.equal(ledger.unaccountedRequests, 1);
    assert.equal(ledger.diagnosticFile, diagnosticFile);
    assert(!JSON.stringify(ledger).includes('message'));
  });

  it('records failed and incomplete terminal metadata while accounting available usage', async () => {
    for (const type of ['response.failed', 'response.incomplete']) {
      const budget = create();

      await budget.reserve('request', false);
      budget.capture(sse(`data: ${JSON.stringify({
        type,
        response: {
          id: 'resp_test',
          error: { code: 'server_error', message: 'Provider could not finish' },
          incomplete_details: { reason: 'max_output_tokens' },
          usage: { input_tokens: 9, output_tokens: 4 },
          output: [{ arguments: 'never-retain-this' }]
        }
      })}\n\n`));
      await budget.drain();
    }

    const ledger = await read(file);

    assert.equal(ledger.unaccountedRequests, 0);
    assert.equal(ledger.accountedRequests, 2);
    assert.equal(ledger.inputTokens, 18);
    assert.equal(ledger.outputTokens, 8);
    const diagnostics = await read(diagnosticFile);

    assert.equal(diagnostics.length, 2);
    assert.equal(diagnostics[1].reason, 'max_output_tokens');
    assert(!JSON.stringify(diagnostics).includes('never-retain-this'));
  });

  it('keeps successful usage accounting unchanged and creates no private file', async () => {
    const budget = create();

    await budget.reserve('request', false);
    budget.capture(sse('data: {"type":"response.completed","response":{"usage":{"input_tokens":3,"output_tokens":2}}}\n\ndata: [DONE]\n\n'));
    await budget.drain();
    assert.equal((await read(file)).accountedRequests, 1);
    await assert.rejects(readFile(diagnosticFile), { code: 'ENOENT' });
  });

  it('reserves actual portable summary ceilings before transport within the persisted aggregate limits', async () => {
    const budget = new AutonomousPaidBudget(file, undefined, {}, AUTONOMOUS_PORTABLE_BUDGET_LIMITS);

    await budget.reserve('summary', true, 32_768);
    await budget.reserve('reply', false, 2000);
    const ledger = await read(file);

    assert.equal(ledger.compactions, 1);
    assert.equal(ledger.requests, 1);
    assert.equal(ledger.reservedOutputTokens, 34_768);
    assert.deepEqual(ledger.limits, { requests: 60, compactions: 8, inputBytes: 12_000_000, reservedOutputTokens: 770_048 });

    for (const invalid of [0, -1, 1.5, NaN, Infinity])
      assert.throws(() => budget.reserve('reply', false, invalid));

    assert.deepEqual(await read(file), ledger);
  });

  it('accounts the final Gemini streaming usage once, including thinking tokens', async () => {
    const budget = create();

    await budget.reserve('reply', false, 4096);
    budget.capture(sse('data: {"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2,"thoughtsTokenCount":3}}\n\n'
      + 'data: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5,"thoughtsTokenCount":7}}\n\n'), 'google');
    await budget.drain();
    const ledger = await read(file);

    assert.equal(ledger.inputTokens, 10);
    assert.equal(ledger.outputTokens, 12);
    assert.equal(ledger.accountedRequests, 1);
    assert.equal(ledger.unaccountedRequests, 0);
    await assert.rejects(readFile(diagnosticFile), { code: 'ENOENT' });
  });

  it('combines Claude start and terminal usage without adding cumulative output twice', async () => {
    const budget = create();

    await budget.reserve('summary', true, 16_384);
    budget.capture(sse('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_creation_input_tokens":20,"cache_read_input_tokens":30,"output_tokens":1}}}\n\n'
      + 'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":15}}\n\n'
      + 'event: message_stop\ndata: {"type":"message_stop"}\n\n'), 'anthropic');
    await budget.drain();
    const ledger = await read(file);

    assert.equal(ledger.inputTokens, 60);
    assert.equal(ledger.outputTokens, 15);
    assert.equal(ledger.accountedRequests, 1);
    assert.equal(ledger.unaccountedRequests, 0);
    await assert.rejects(readFile(diagnosticFile), { code: 'ENOENT' });
  });

  it('keeps interrupted portable streams unaccounted and accounts ordinary JSON responses', async () => {
    const budget = create();

    await budget.reserve('reply', false);
    budget.capture(sse('data: {"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2}}\n\n'), 'google');
    await budget.drain();
    assert.equal((await read(file)).unaccountedRequests, 1);
    await budget.reserve('json reply', false);
    budget.capture(new Response('{"usage":{"input_tokens":9,"output_tokens":4}}'), 'anthropic');
    await budget.drain();
    assert.equal((await read(file)).inputTokens, 9);
    assert.equal((await read(file)).outputTokens, 4);
    assert.equal((await read(file)).accountedRequests, 1);
    assert.equal((await read(file)).unaccountedRequests, 1);
    await budget.reserve('json reply', false);
    budget.capture(new Response('{"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2,"thoughtsTokenCount":1}}'), 'google');
    await budget.drain();
    assert.equal((await read(file)).inputTokens, 12);
    assert.equal((await read(file)).outputTokens, 7);
    assert.equal((await read(file)).accountedRequests, 2);
    assert.equal((await read(file)).unaccountedRequests, 1);
  });

  it('does not lose reported usage when private diagnostic storage fails', async () => {
    const budget = new AutonomousPaidBudget(file, undefined, { file });

    await budget.reserve('request', false);
    budget.capture(sse('data: {"type":"response.incomplete","response":{"usage":{"input_tokens":3,"output_tokens":2}}}\n\n'));
    await budget.drain();
    assert.equal((await read(file)).accountedRequests, 1);
    assert.equal((await read(file)).unaccountedRequests, 0);
  });

  it('caps private evidence independently of request accounting', async () => {
    const budget = create();

    for (let i = 0; i < 40; i++)
      budget.captureFailure('responses.provider_stream', new Error('bounded failure'));

    await budget.drain();
    assert.equal((await read(diagnosticFile)).length, 32);
    const ledger = await read(file);

    assert.equal(ledger.requests, 0);
    assert.equal(ledger.diagnosticCount, 32);
  });

  it('records missing terminals and malformed streams without copying their bytes', async () => {
    const budget = create();

    budget.capture(sse('data: {"type":"response.output_text.delta","delta":"not-evidence"}\n\n'));
    budget.capture(sse('data: invalid-private-event\n\n'));
    await budget.drain();
    const diagnostics = await read(diagnosticFile);

    assert(diagnostics.some((entry: { kind: string }) => entry.kind === 'provider_stream_without_terminal'));
    // JSON parser errors can quote their input: those messages must be suppressed.
    assert(!JSON.stringify(diagnostics).includes('not-evidence'));
    assert(!JSON.stringify(diagnostics).includes('invalid-private-event'));
  });

  it('preserves local exceptions, stream values and exception identity with bounded private causes', async () => {
    const budget = create();
    const failure = new Error(`local ${secret}`, { cause: new Error('Bearer private-bearer-token') });

    await assert.rejects(budget.observeFailure('responses.handleToolCallBatch', async () => {
      throw failure;
    }), error => error === failure);
    const received: number[] = [];
    const source = (async function*() {
      yield 7;

      throw failure;
    })();

    await assert.rejects(async () => {
      for await (const value of budget.observeStream(source))
        received.push(value);
    }, error => error === failure);
    await budget.drain();
    assert.deepEqual(received, [7]);
    const diagnostics = await read(diagnosticFile);

    assert.equal(diagnostics.length, 2);
    assert.equal(diagnostics[0].errors[0].message, 'local [redacted]');
    assert.equal(diagnostics[0].errors[1].message, 'Bearer [redacted]');
    assert(diagnostics[1].errors[0].stack.length <= 3000);
    assert(!JSON.stringify(diagnostics).includes(secret));
  });

  it('records portable stream failures with their provider stage and preserves the original exception', async () => {
    const budget = create();
    const failure = new Error(`portable ${secret}`);
    const source = (async function*() {
      yield 1;

      throw failure;
    })();

    await assert.rejects(async () => {
      for await (const value of budget.observeStream(source, 'google.provider_stream'))
        assert.equal(value, 1);
    }, error => error === failure);
    await budget.drain();

    const diagnostics = await read(diagnosticFile);

    assert.equal(diagnostics[0].stage, 'google.provider_stream');
    assert.equal(diagnostics[0].errors[0].message, 'portable [redacted]');
    assert.equal((await read(file)).requests, 0);
  });

  it('preserves all default limits and rejects overflow without changing the persisted ledger', async () => {
    const limits = { requests: 60, compactions: 20, inputBytes: 4_000_000, reservedOutputTokens: 262_144 };

    for (const field of Object.keys(limits) as (keyof AutonomousPaidBudgetLimits)[]) {
      const compact = field === 'compactions';
      const increment = field === 'reservedOutputTokens' ? 4096 : 1;
      const initial = {
        requests: 0,
        compactions: 0,
        inputBytes: 0,
        reservedOutputTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        [field]: limits[field] - increment
      };

      await writeFile(file, JSON.stringify(initial));
      const budget = new AutonomousPaidBudget(file);

      await budget.reserve('x', compact);
      const full = await read(file);

      assert.equal(full[field], limits[field]);
      await assert.rejects(budget.reserve('x', compact), /budget is exhausted/);
      assert.deepEqual(await read(file), full, field);
    }
  });

  it('enforces custom limits, accounts UTF-8 bytes and retains uncertainty when a replacement reaches its cap', async () => {
    const limits = { requests: 2, compactions: 1, inputBytes: 12, reservedOutputTokens: 16_384 };
    const budget = new AutonomousPaidBudget(file, undefined, {}, limits);

    limits.requests = 99; // Caller mutation must not enlarge the snapshotted limit.
    await budget.reserve('café', false);
    await budget.reserve('é', false);
    const replacement = new AutonomousPaidBudget(file, undefined, {}, { ...limits, requests: 2 });

    await replacement.reserve('12345', true);
    const full = await read(file);

    assert.equal(full.inputBytes, 12);
    assert.equal(full.reservedOutputTokens, 16_384);
    assert.equal(full.unaccountedRequests, 3);
    await assert.rejects(budget.reserve('', false), /budget is exhausted/);
    await assert.rejects(replacement.reserve('', true), /budget is exhausted/);
    assert.deepEqual(await read(file), full);
  });

  it('enforces each custom budget independently', async () => {
    const generous = { requests: 10, compactions: 10, inputBytes: 100, reservedOutputTokens: 100_000 };

    for (const field of Object.keys(generous) as (keyof AutonomousPaidBudgetLimits)[]) {
      await writeFile(file, JSON.stringify({
        requests: 0,
        compactions: 0,
        inputBytes: 0,
        reservedOutputTokens: 0,
        inputTokens: 0,
        outputTokens: 0
      }));
      const compact = field === 'compactions';
      const limits = { ...generous, [field]: field === 'reservedOutputTokens' ? 4096 : 1 };
      const budget = new AutonomousPaidBudget(file, undefined, {}, limits);

      await budget.reserve('x', compact);
      const full = await read(file);

      await assert.rejects(budget.reserve('x', compact), /budget is exhausted/);
      assert.deepEqual(await read(file), full, field);
    }
  });

  it('validates custom limits and keeps the selected soak profile finite', () => {
    for (const field of Object.keys(AUTONOMOUS_SOAK_BUDGET_LIMITS) as (keyof AutonomousPaidBudgetLimits)[]) {
      for (const invalid of [0, -1, 1.5, NaN, Infinity]) {
        assert.throws(() => new AutonomousPaidBudget(file, undefined, {}, { ...AUTONOMOUS_SOAK_BUDGET_LIMITS, [field]: invalid }),
          /positive integers/);
      }
    }

    assert.deepEqual(AUTONOMOUS_SOAK_BUDGET_LIMITS, {
      requests: 100, compactions: 4, inputBytes: 16_000_000, reservedOutputTokens: 442_368,
    });
    assert(Object.isFrozen(AUTONOMOUS_SOAK_BUDGET_LIMITS));
  });
});
