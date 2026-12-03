import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { AutonomousPaidBudget } from '../../../acceptance/runs/AutonomousPaidBudget.ts';
import { waitForModelRelease } from '../../../acceptance/runs/AutonomousBackendProcess.ts';

describe('Autonomous acceptance request controls', () => {
  let directory: string;
  let file: string;
  const empty = {
    requests: 0,
    compactions: 0,
    inputBytes: 0,
    reservedOutputTokens: 0,
    inputTokens: 0,
    outputTokens: 0
  };
  const readBudget = async () => JSON.parse(await readFile(file, 'utf8'));

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-paid-budget-test-'));
    file = join(directory, 'budget.json');
    await writeFile(file, JSON.stringify(empty));
  });

  afterEach(async () => {
    assert(directory.startsWith(join(tmpdir(), 'gaia-paid-budget-test-')));
    await rm(directory, { recursive: true, force: true });
  });

  it('serializes concurrent reservations and preserves uncertain usage across child replacement', async () => {
    const budget = new AutonomousPaidBudget(file);

    await Promise.all(Array.from({ length: 20 }, () => budget.reserve('café', false)));
    const replacement = new AutonomousPaidBudget(file);

    await replacement.reserve('compact', true);
    const stored = await readBudget();

    assert.equal(stored.requests, 20);
    assert.equal(stored.compactions, 1);
    assert.equal(stored.inputBytes, 20 * Buffer.byteLength('café') + 7);
    assert.equal(stored.unaccountedRequests, 21);
  });

  it('drains delayed response usage before shutdown and clears its persisted uncertainty', async () => {
    const budget = new AutonomousPaidBudget(file);

    await budget.reserve('request', false);
    let finish!: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ usage: { input_tokens: 60, output_tokens: 12 } })));
        finish = () => controller.close();
      }
    });

    budget.capture(new Response(stream));
    let drained = false;
    const draining = budget.drain().then(() => {
      drained = true;
    });

    await nextTurn();
    assert.equal(drained, false);
    finish();
    await draining;
    const stored = await readBudget();

    assert.equal(stored.inputTokens, 60);
    assert.equal(stored.outputTokens, 12);
    assert.equal(stored.accountedRequests, 1);
    assert.equal(stored.unaccountedRequests, 0);
  });

  it('retains uncertain usage when a provider response omits its usage', async () => {
    const observations: Record<string, unknown>[] = [];
    const budget = new AutonomousPaidBudget(file, value => observations.push(value));

    await budget.reserve('request', false);
    budget.capture(Response.json({ output: [] }));
    await budget.drain();
    assert.equal((await readBudget()).unaccountedRequests, 1);
    assert.deepEqual(observations, [{ kind: 'usage-capture-failed' }]);
  });

  it('rejects an exhausted persisted budget without resetting it on a replacement', async () => {
    await writeFile(file, JSON.stringify({ ...empty, requests: 60 }));
    await assert.rejects(new AutonomousPaidBudget(file).reserve('request', false), /budget is exhausted/);
    assert.deepEqual(await readBudget(), { ...empty, requests: 60 });
  });

  it('counts usage on an incomplete streaming response', async () => {
    const budget = new AutonomousPaidBudget(file);

    await budget.reserve('request', false);
    budget.capture(new Response('data: {"type":"response.incomplete","response":{"usage":{"input_tokens":9,"output_tokens":4}}}\n\n',
      { headers: { 'content-type': 'text/event-stream' } }));
    await budget.drain();
    assert.equal((await readBudget()).unaccountedRequests, 0);
    assert.equal((await readBudget()).outputTokens, 4);
  });

  it('aborts a held model boundary promptly and removes its release callback', async () => {
    const controller = new AbortController();
    const releases = new Map<number, () => void>();
    const reason = new Error('Owner cancelled');
    const waiting = waitForModelRelease(releases, 2, controller.signal);

    controller.abort(reason);
    await assert.rejects(waiting, error => error === reason);
    assert.equal(releases.size, 0);
    await assert.rejects(waitForModelRelease(releases, 3, controller.signal), error => error === reason);
    assert.equal(releases.size, 0);
  });

  it('releases a held model boundary once without leaking the callback', async () => {
    const releases = new Map<number, () => void>();
    const waiting = waitForModelRelease(releases, 4);

    releases.get(4)!();
    await waiting;
    assert.equal(releases.size, 0);
  });
});
