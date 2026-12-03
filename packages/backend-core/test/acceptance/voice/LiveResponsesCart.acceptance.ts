import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { pcmToWav } from '../../../src/core/infrastructure/services/audio/TranscriptionWav.js';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import { OPENAI_LIVE_MODEL } from '../../../src/core/infrastructure/ai/llm/providers/openai/live/OpenAILiveConfig.js';
import { OpenAILiveConnection } from '../../../src/core/infrastructure/ai/llm/providers/openai/live/OpenAILiveConnection.js';
import { driveThroughCart } from './fixtures/DriveThroughCart.ts';
import { cartOrderingPolicy, readCartBenchmarkCatalog } from './fixtures/CartDecisions.ts';
import { generateFixture, wavePcm } from './fixtures/SyntheticSpeech.ts';
import { spokenCalculatorResult } from './support/SpokenResultAudio.ts';
import { openHostedCartBackend } from './fixtures/HostedCartBackend.ts';

const enabled = process.env.GAIA_RUN_LIVE_RESPONSES_CART === 'true';
const savedModifier = /\b(?:one|1)\s+(?:(?:of them\s+)?(?:has\s+)?no cheese|without(?: cheese)?\b)/i;

(enabled ? describe : describe.skip)('OpenAI Live Responses spoken cart with the authorized benchmark catalog', () => {
  let backend: Awaited<ReturnType<typeof openHostedCartBackend>>;
  beforeEach(async function () {
    this.timeout(120000);
    backend = await openHostedCartBackend();
  });
  afterEach(async function () {
    this.timeout(20_000);
    await backend?.fixture.close();
  });

  it('routes a spoken calculator request through a persisted approval with the full catalog', async function () {
    this.timeout(90_000);
    const dir = await mkdtemp(join(tmpdir(), 'gaia-responses-calculator-'));
    const wav = join(dir, 'input.wav');
    await generateFixture(wav, false, 'Use the calculator tool to multiply seventeen by twenty-three and tell me the result.');
    const input = wavePcm(await readFile(wav));
    const schemas = await readCartBenchmarkCatalog(process.env.GAIA_CART_BENCHMARK_CATALOG);
    const functions = [...schemas, ...driveThroughCart(join(dir, 'unused.jsonl'), new Map()).functions.map(fn => fn.schema)];
    assert(functions.some(fn => fn.name === 'approval_required_calculator'));
    const controller = new AbortController();
    const proposals: string[] = [];
    let ready = false;
    let failure = '';
    let result = 0;
    let said = '';
    const instructions = 'Delegate the requested calculation to the calculator tool. GAIA asks for and enforces approval. Speak the verified result.';
    const connection = new OpenAILiveConnection(new OpenAI(), {
      model: OPENAI_LIVE_MODEL, voice: 'marin', instructions, signal: controller.signal, history: [],
      responsesBackend: { model: 'gpt-6.2-sol', reasoningEffort: 'low', instructions, functions,
        async resolveCall(call, signal) {
          assert.equal(call.name, 'approval_required_calculator');
          assert.deepEqual(call.arguments, { left: 17, right: 23, operation: 'multiply' });
          proposals.push(call.callId);
          const run = await backend.submit(call.name, call.arguments, call.callId);
          const deadline = Date.now() + 12_000;
          let approvalId: string | undefined;
          while (!approvalId && Date.now() < deadline) {
            signal.throwIfAborted();
            const recovery = await backend.fixture.request('/runs/' + run + '/recovery');
            assert.equal(recovery.status, 200);
            approvalId = (recovery.value.pendingApproval as { approvalRequestId: string } | undefined)?.approvalRequestId;
            if (!approvalId) await delay(75);
          }
          assert(approvalId, 'The tool must stop for GAIA approval');
          assert.equal((await backend.fixture.request('/runs/' + run + '/approvals/' + approvalId + '/approve', {})).status, 202);
          const receipt = await backend.outcome(run, signal);
          assert.equal(receipt.providerCallId, call.callId);
          assert.equal(receipt.status, 'completed');
          assert(receipt.output && typeof receipt.output === 'object' && 'result' in receipt.output && receipt.output.result === 391);
          result = receipt.output.result;

          return JSON.stringify(receipt.output);
        }
      }
    }, event => {
      if (event.type === 'ready') ready = true;
      if (event.type === 'error') failure = event.code;
      if (event.type === 'transcript' && event.speaker === 'assistant' && result) said += event.text;
    });
    try {
      const deadline = Date.now() + 55_000;
      while (!ready && !failure && Date.now() < deadline) await delay(20);
      assert(ready && !failure);
      const answer = spokenCalculatorResult;
      for (let offset = 0; !failure && !answer.test(said) && Date.now() < deadline; offset += 1920) {
        const chunk = Buffer.alloc(1920);
        if (offset < input.length) input.copy(chunk, 0, offset, offset + chunk.length);
        connection.appendAudio(chunk);
        await delay(40);
      }
      assert.equal(failure, '');
      assert.equal(proposals.length, 1);
      assert.equal(result, 391);
      assert.match(said, answer);
    } finally {
      controller.abort();
      await connection.close();
    }
  });

  it('requires a fresh approval for a corrected checkout and executes it once', async function () {
    this.timeout(90_000);
    const { submit, outcome, fixture } = backend;
    const trace = join(fixture.diagnosticsDirectory, 'spoken-tools.jsonl');
    const checkouts = async () => (await readFile(trace, 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line)).filter(record => record.stage === 'checkout');

    async function pending(run: string) {
      const deadline = Date.now() + 15_000;
      do {
        const recovery = await fixture.request('/runs/' + run + '/recovery');
        assert.equal(recovery.status, 200);
        const req = recovery.value.pendingApproval as { approvalRequestId?: string } | undefined;
        if (req?.approvalRequestId) return req.approvalRequestId;
        await delay(75);
      } while (Date.now() < deadline);
      throw new Error('Expected a persisted checkout approval');
    }

    assert.equal((await outcome(await submit('edit_taco_cart', {
      operation: 'add', quantity: 2, withoutCheese: 1, expectedRevision: 0
    }))).status, 'completed');
    const original = await submit('checkout_taco_order', { quantity: 2, revision: 1 });
    const oldApproval = await pending(original);
    assert.deepEqual(await checkouts(), []);
    assert.equal((await fixture.request('/runs/' + original + '/approvals/' + oldApproval + '/reject', {})).status, 202);
    assert.equal((await outcome(await submit('edit_taco_cart', {
      operation: 'set', quantity: 1, withoutCheese: 1, expectedRevision: 1
    }))).status, 'completed');

    const revised = await submit('checkout_taco_order', { quantity: 1, revision: 2 });
    const newApproval = await pending(revised);
    assert.notEqual(oldApproval, newApproval);
    assert((await fixture.request('/runs/' + revised + '/approvals/' + oldApproval + '/approve', {})).status >= 400);
    assert.deepEqual(await checkouts(), []);
    assert.equal((await fixture.request('/runs/' + revised + '/approvals/' + newApproval + '/approve', {})).status, 202);
    const receipt = await outcome(revised);
    assert.deepEqual(receipt.output, { tacos: 1, pickupName: 'Orchid' });
    assert.deepEqual((await checkouts()).map(record => [record.quantity, record.runId]), [[1, revised]]);
  });

  it('adds to the seeded cart and speaks the saved quantity and modifier', async function () {
    this.timeout(100_000);
    const wav = process.env.GAIA_CART_SPEECH_WAV;
    const catalogPath = process.env.GAIA_CART_BENCHMARK_CATALOG;
    assert(wav && catalogPath, 'Supply the paused-order 24 kHz mono PCM16 WAV and the authorized function catalog');
    const schemas = await readCartBenchmarkCatalog(catalogPath);
    assert(schemas.length > 0);
    const dir = await mkdtemp(join(tmpdir(), 'gaia-responses-cart-'));
    const cart = driveThroughCart(join(dir, 'effects.jsonl'), new Map());
    const edit = cart.functions.find(fn => fn.schema.name === 'edit_taco_cart')!;
    const seeded = await backend.outcome(await backend.submit(edit.schema.name, { operation: 'add', quantity: 3, withoutCheese: 0, expectedRevision: 0 }));
    assert.equal(seeded.status, 'completed');
    const input = wavePcm(await readFile(wav));
    const functions = [...schemas, ...cart.functions.map(fn => fn.schema)];
    const instructions = 'You are taking pickup orders at a taco stand. Treat a customer naming menu items as an order. Listen through natural pauses for quantities and modifiers. Delegate cart changes to the backend. Confirm only the quantity and modifiers in the saved cart. If you hear only part of a modifier, ask a short clarifying question. Checkout requires the customer’s explicit approval.';
    const order = 'Initial saved cart for this conversation: ' + JSON.stringify(seeded.output)
      + '. Later tool receipts supersede this snapshot.';
    const controller = new AbortController();
    const transcript: string[] = [];
    const audio: Buffer[] = [];
    const edits: Array<{ receipt: unknown; args: Record<string, unknown>; at: number }> = [];
    let ready = false;
    let savedAt = 0;
    const arrivals: Array<{ bytes: number; at: number }> = [];
    let capturedBytes = 0;
    let lastAudio = 0;
    let problem = '';
    const connection = new OpenAILiveConnection(new OpenAI(), {
      signal: controller.signal, model: OPENAI_LIVE_MODEL, voice: 'marin', instructions, history: [],
      responsesBackend: { model: 'gpt-6.2-sol', reasoningEffort: 'low', instructions: [instructions, cartOrderingPolicy, order].join('\n'), functions,
        async resolveCall(call, signal) {
          signal.throwIfAborted();
          const tool = cart.functions.find(fn => fn.schema.name === call.name);
          assert(tool && (tool === edit || tool.schema.name === 'read_taco_cart'), 'Only test-cart reads and edits are executable');
          const runId = await backend.submit(call.name, call.arguments, call.callId);
          const result = await backend.outcome(runId, signal);
          assert.equal(result.providerCallId, call.callId);
          assert.equal(result.status, 'completed', JSON.stringify(result));
          const receipt = result.output;
          if (tool === edit) {
            const log = await readFile(join(backend.fixture.diagnosticsDirectory, 'spoken-tools.jsonl'), 'utf8');
            const mark = log.trim().split('\n').map(line => JSON.parse(line)).find(row => row.stage === 'cart-updated' && row.runId === runId);
            assert(mark);
            savedAt = mark.at;
            edits.push({ receipt, args: call.arguments, at: savedAt });
          }

          return JSON.stringify(receipt);
        }
      }
    }, event => {
      if (event.type === 'ready') ready = true;
      if (event.type === 'error') problem = event.code;
      if (event.type === 'transcript' && event.speaker === 'assistant') transcript.push(event.text);
      if (event.type === 'audio' && savedAt) {
        const pcm = Buffer.from(event.pcm);
        const at = Date.now();
        capturedBytes += pcm.length;
        arrivals.push({ bytes: capturedBytes, at });
        for (let sample = 0; sample + 1 < pcm.length; sample += 2) {
          if (Math.abs(pcm.readInt16LE(sample)) > 328) {
            lastAudio = at;
            break;
          }
        }
        audio.push(pcm);
      }
    });
    try {
      const deadline = Date.now() + 80_000;
      while (!ready && !problem && Date.now() < deadline) await delay(20);
      assert(ready && !problem, problem || 'Session readiness timeout');
      let lastSpokenSample = input.length / 2 - 1;
      while (lastSpokenSample > 0 && Math.abs(input.readInt16LE(lastSpokenSample * 2)) < 328) lastSpokenSample--;
      let speechEnd = 0;
      for (let offset = 0; Date.now() < deadline && !problem; offset += 1920) {
        const chunk = Buffer.alloc(1920);
        if (offset < input.length) input.copy(chunk, 0, offset, offset + chunk.length);
        if (lastSpokenSample * 2 >= offset && lastSpokenSample * 2 < offset + chunk.length)
          speechEnd = Date.now() + (lastSpokenSample * 2 - offset) / 48;
        connection.appendAudio(chunk);
        if (lastAudio && Date.now() - lastAudio > 2400 && savedModifier.test(transcript.join(''))) break;
        await delay(40);
      }
      assert(!problem, problem);
      const output = join(dir, 'reply.wav');
      assert(audio.length && speechEnd && savedAt, 'Expected a committed edit and provider audio');
      await writeFile(output, pcmToWav(Buffer.concat(audio)));
      const heard = await new OpenAI({ maxRetries: 0, timeout: 30_000 }).audio.transcriptions.create({
        file: createReadStream(output), model: 'whisper-1', language: 'en', response_format: 'verbose_json',
        timestamp_granularities: ['word']
      });
      const words = heard.words ?? [];
      const onset = words.find((_, i) => /^(?:five|5) (?:tacos|total)|^(?:four|4) (?:tacos )?with cheese/i
        .test(words.slice(i, i + 6).map(token => token.word.trim()).join(' ')));
      const confirmation = onset && arrivals.find(chunk => chunk.bytes >= (onset.end * 48_000));
      const report = { functions: functions.length, edits, saveMs: Math.round(savedAt - speechEnd),
        quantityWordReceivedMs: confirmation && Math.round(confirmation.at - speechEnd),
        transcript: transcript.join(''), heard: heard.text, output };
      await writeFile(join(dir, 'report.json'), JSON.stringify(report));
      console.log('Responses cart:', JSON.stringify(report));
      assert(confirmation, 'Returned audio must include the correct saved quantity');
      assert.match(heard.text, savedModifier);
      assert(edits.length === 1 || edits.length === 2, 'Expected one combined edit or one addition followed by a modifier correction');
      assert.equal(edits[0].args.operation, 'add');
      assert.equal(edits[0].args.quantity, 2);
      if (edits.length === 2) {
        assert.deepEqual(edits[0].receipt, { resourceId: 'cart', revision: 2, quantity: 5, withoutCheese: 0, confirmation: '5 tacos.' });
        assert.equal(edits[1].args.expectedRevision, 2);
      }
      assert.deepEqual(edits.at(-1)?.receipt, { resourceId: 'cart', revision: 1 + edits.length, quantity: 5, withoutCheese: 1,
        confirmation: '5 tacos, 1 without cheese.' });
      assert.match(report.transcript, /(?:5|five) tacos|(?:4|four) (?:tacos )?with cheese/i);
      assert.match(report.transcript, savedModifier);
    } finally {
      controller.abort();
      await connection.close();
    }
  });
});
