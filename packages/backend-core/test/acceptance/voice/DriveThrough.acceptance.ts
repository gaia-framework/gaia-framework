import assert from 'node:assert/strict';
import { acceptanceVoiceModelId } from './support/AcceptanceLiveModel.ts';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import puppeteer, { type Page } from 'puppeteer';
import { createServer } from 'vite';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { renderedConfirmation } from './support/SpokenResultAudio.ts';
import { generateFixture } from './fixtures/SyntheticSpeech.ts';
import { cartDecisionRequestCount, readCartBenchmarkCatalog } from './fixtures/CartDecisions.ts';

const trial = process.env.GAIA_RUN_DRIVE_THROUGH_ACCEPTANCE === 'true' ? describe : describe.skip;
const model = 'openai/gpt-6.2-sol';
const cartTools = [{ name: 'read_taco_cart' }, { name: 'edit_taco_cart' }, { name: 'checkout_taco_order' }];
type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
type Mark = { stage: string; topic?: string; quantity?: number; runId?: string; entryId?: string; model?: string; at: number };

const warmEdits = process.env.GAIA_CART_SPEECH_WAV
  ? ['three', 'four', 'five'].map((word, i) => ({ speech: 'Add one more regular taco to my current cart.', quantity: i + 3, word, plain: 0 }))
  : [
      { speech: 'Two tacos.', quantity: 2, word: 'two', plain: 0 },
      { speech: 'Two more.', quantity: 4, word: 'four', plain: 0 },
      { speech: 'Make that one.', quantity: 1, word: 'one', plain: 0 },
      { speech: 'Two tacos, one without cheese.', quantity: 3, word: 'three', plain: 1 }
    ];

async function until<T>(read: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + 30000;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await delay(100);
  } while (Date.now() < deadline);

  throw new Error('Timed out waiting for ' + label);
}

async function trace(fixture: Fixture): Promise<Mark[]> {
  try {
    const text = await readFile(join(fixture.diagnosticsDirectory, 'spoken-tools.jsonl'), 'utf8');
    return text.trim().split('\n').map(line => JSON.parse(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Match the provider event by its delegation ID and the remaining boundaries by durable Run ID. */
function decisionTiming(marks: Mark[], change: Mark, speechEnd: number, speechStart: number) {
  const own = marks.filter(mark => mark.runId === change.runId);
  const claim = own.find(mark => mark.stage === 'handoff-claim');
  const handoff = claim && marks.find(mark => mark.stage === 'provider-handoff' && mark.topic === claim.topic);
  const review = own.find(mark => mark.stage === 'resolver');
  const used = own.some(mark => mark.stage === 'run-used-proposal');
  const start = own.find(mark => mark.stage === 'first-model-start');
  const end = own.find(mark => mark.stage === 'first-model-end');
  // Attribute late revisions only when the measured interval has one user entry.
  const captions = marks.filter(mark => mark.stage === 'user-caption' && mark.at >= speechStart);
  const lastCaption = new Set(captions.map(mark => mark.entryId)).size === 1 ? captions.at(-1) : undefined;
  if (!claim || !handoff || !review || !start || !end) return { route: 'ordinary or incomplete trace' };

  return { route: used ? 'joint decision' : 'ordinary Run after review', speechToHandoffMs: Math.round(handoff.at - speechEnd),
    speechEndToLastCaptionMs: lastCaption && Math.round(lastCaption.at - speechEnd),
    captionLeadMs: lastCaption && handoff.at - lastCaption.at,
    decisionToolCount: start.topic && Number(start.topic), decisionModel: start.model,
    receiptToClaimMs: claim.at - handoff.at, claimToReviewMs: review.at - claim.at, reviewToModelMs: start.at - review.at,
    modelMs: end.at - start.at, modelToHandlerMs: change.at - end.at };
}

type CartReadback = {
  expected?: RegExp;
  receivedAt: number;
  lastSpeechFrameAt: number;
  receivedSamples: number;
  speechEndSample: number;
  playbackPosition: number;
};
type WarmSample = { toVisibleMs: number; toUsefulSpeechMs: number };

async function waitForReadback(readback: CartReadback, committedAt: number) {
  await until(() => readback.receivedAt >= committedAt ? true : undefined, 'caption for the committed quantity');
  // GPT Live keeps sending near-silent PCM between turns, so its playback queue can stay nonempty.
  // Wait for Chrome to render the last audible sample, even if the final caption arrived first.
  // The playback cursor includes samples cleared on earlier turns. The independent transcription
  // below determines whether the browser actually rendered the requested confirmation.
  await until(() => readback.lastSpeechFrameAt >= committedAt && readback.playbackPosition >= readback.speechEndSample
    && Date.now() - readback.lastSpeechFrameAt >= 800 ? true : undefined, 'browser playback of the committed result');
}

function observeOutput(readback: CartReadback, audio: string) {
  const pcm = Buffer.from(audio, 'base64');
  const start = readback.receivedSamples;
  readback.receivedSamples += pcm.length / 2;
  for (let i = pcm.length - 2; i >= 0; i -= 2) {
    if (Math.abs(pcm.readInt16LE(i)) <= 0.002 * 32768) continue;
    readback.lastSpeechFrameAt = Date.now();
    readback.speechEndSample = start + i / 2 + 1;
    break;
  }
}

function latencySummary(samples: number[]) {
  const sorted = samples.sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[middle]) / 2;

  return { median, p95: sorted[Math.ceil(sorted.length * 0.95) - 1] };
}

async function measureWarmEdits(page: Page, fixture: Fixture, clips: string[], results: Map<string, number>,
  readback: CartReadback, seed: number[], record: (row: WarmSample) => void) {
  await page.evaluate('OrderMic.waitForQuiet()');
  const rows = [];
  for (const [index, edit] of warmEdits.entries()) {
    const quantityPhrase = '(?:' + edit.word + '|' + edit.quantity + String.raw`)(?: regular)? tacos?\b`;
    readback.expected = new RegExp(String.raw`\b` + quantityPhrase, 'i');
    readback.receivedAt = 0;
    await page.evaluate('OrderMic.capturePlayback()');
    const simulateNoise = !process.env.GAIA_CART_SPEECH_WAV;
    const speechStart = Date.now();
    const end = await page.evaluate('OrderMic.speak(' + JSON.stringify(clips[index]) + ', ' + simulateNoise + ')') as number;
    const revision = seed.length + index + 1;
    const change = await until(async () => (await trace(fixture)).filter(m => m.stage === 'cart-updated')[revision - 1],
      'cart revision ' + revision + ' after ' + edit.speech);
    assert.equal(change.quantity, edit.quantity, edit.speech);
    const board = await page.waitForSelector('output[data-resource="cart"][data-revision="' + revision + '"]');
    assert(board);
    const expectedBoard = edit.quantity + (edit.quantity === 1 ? ' taco' : ' tacos') + (edit.plain ? ', 1 without cheese.' : '.');
    assert.equal(await board.evaluate(node => node.textContent), expectedBoard);
    const visible = await page.evaluate((rev) => performance.timeOrigin + performance.getEntriesByName('cart-visible-' + rev)[0].startTime, revision);
    await until(() => results.get(change.runId!), 'saved confirmation');
    await waitForReadback(readback, change.at);
    const audio = await page.evaluate('OrderMic.playback()') as Parameters<typeof renderedConfirmation>[0];
    // Speech is eligible from the saved edit, including playback before the client sees the terminal Run event.
    const spokenReceipt = quantityPhrase + (edit.plain ? String.raw`[\s,.;–—-]+(?:with )?(?:one|1) (?:without|with no) cheese\b` : '');
    const spoken = await renderedConfirmation(audio, new RegExp('^' + spokenReceipt, 'i'), change.at);
    const row = { speech: edit.speech, quantity: edit.quantity, toHandlerMs: Math.round(change.at - end),
      toVisibleMs: Math.round(visible - end), toUsefulSpeechMs: Math.round(spoken - end) };
    console.info('Warm cart edit', { ...row, ...decisionTiming(await trace(fixture), change, end, speechStart) });
    record(row);
    rows.push(row);
  }
  console.table(rows);
  const expected = [...seed, ...warmEdits.map(edit => edit.quantity)];
  const marks = await trace(fixture);
  assert.deepEqual(marks.filter(m => m.stage === 'cart-updated').map(m => m.quantity), expected);
  if (process.env.GAIA_CART_BENCHMARK_CATALOG) {
    assert(!marks.some(mark => mark.stage === 'unexpected-catalog'), 'A first decision received a different catalog');
    assert(marks.some(mark => mark.stage === 'first-model-start' && mark.model === model),
      'The requested full-catalog first decision was never sent');
  }

  return rows;
}

async function exercise(page: Page, fixture: Fixture, frontend: string, dir: string, scenario: string, record: (row: WarmSample) => void) {
  const reject = scenario === 'reject';
  const warm = scenario.startsWith('warm');
  const warmEmptyCart = warm && !process.env.GAIA_CART_SPEECH_WAV;
  const catalog = await readCartBenchmarkCatalog(process.env.GAIA_CART_BENCHMARK_CATALOG);
  const tools = [...cartTools, ...catalog.map(({ name }) => ({ name }))];
  const conversation = await fixture.request('/conversations', {
    title: 'Drive-through', model, tools, settings: { maxTokens: 4096 },
    instructions: 'You take orders at one taco stand. Menu: tacos with cheese by default, optionally without cheese. Each conversation starts with an empty pickup cart at revision zero. Bare quantities add tacos. Corrections replace the quantity. The latest saved tool receipt is the current cart. Use the cart tools to save changes and place the order. Report the pickup name from the checkout receipt.'
  });
  assert.equal(conversation.status, 200);
  const login = await fetch(fixture.base + '/api/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify(fixture.credentials)
  });
  assert.equal(login.status, 200);

  for (const header of login.headers.getSetCookie()) {
    const pair = header.split(';')[0];
    const index = pair.indexOf('=');
    await page.browserContext().setCookie({ name: pair.slice(0, index), value: pair.slice(index + 1), domain: '127.0.0.1', path: '/' });
  }

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../realtime/browser/SpokenOrderMicrophone.ts', import.meta.url))],
    bundle: true, globalName: 'OrderMic', format: 'iife', write: false
  });
  await page.evaluateOnNewDocument(bundle.outputFiles[0].text);
  const settings = { realtimeCallDisplayMode: 'modal', realtimeUseSelectedTools: true, enabledTools: Object.fromEntries(tools.map(tool => [tool.name, true])) };
  await page.evaluateOnNewDocument(`window._env_ = { VITE_API_BASE_URL: ${JSON.stringify(fixture.base)} };
    localStorage.setItem('userSettings', ${JSON.stringify(JSON.stringify(settings))});`);

  const phrases = [warmEmptyCart
    ? 'Use the cart tool to read my pickup cart and tell me how many tacos are in it.'
    : 'Put two regular tacos in my pickup cart here at the taco stand.'];
  if (!warmEmptyCart) phrases.push(
    'Actually, make that just one taco.', 'Please check out my order.', reject ? 'No, cancel that checkout.' : 'Yes, go ahead.',
    'At this taco stand, put exactly two regular tacos in my current cart.',
    'I would only approve if the taco were free. How much is it?'
  );
  const warmInputStart = phrases.length;
  if (warm) phrases.push(...warmEdits.map(edit => edit.speech));
  const inputs = await Promise.all(phrases.map(async (phrase, index) => {
    if (index >= warmInputStart && process.env.GAIA_CART_SPEECH_WAV)
      return (await readFile(process.env.GAIA_CART_SPEECH_WAV)).toString('base64');

    const path = join(dir, index + '.wav');
    await generateFixture(path, false, phrase);

    return (await readFile(path)).toString('base64');
  }));
  const say = (index: number) => page.evaluate(`OrderMic.speak(${JSON.stringify(inputs[index])})`) as Promise<number>;
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');
  const results = new Map<string, number>();
  const readback: CartReadback = {
    receivedAt: 0, lastSpeechFrameAt: 0, receivedSamples: 0, speechEndSample: 0, playbackPosition: 0
  };
  let latestQuestionAt = 0;
  let receiptAt = 0;
  let microphoneFrames = 0;
  const readyEpochs = new Set<number>();
  cdp.on('Network.webSocketFrameSent', ({ response }) => {
    if (response.opcode === 2) microphoneFrames++;
    if (!response.payloadData.startsWith('{')) return;

    const command = JSON.parse(response.payloadData);
    if (command.type === 'voice.playback.report')
      readback.playbackPosition = command.payload.playedSamples + command.payload.discardedSamples;
  });
  cdp.on('Network.webSocketFrameReceived', ({ response }) => {
    if (!response.payloadData.startsWith('{')) return;

    const event = JSON.parse(response.payloadData);
    if (event.type === 'voice.audio.delta') observeOutput(readback, event.payload.audio);
    if (event.type === 'voice.session.ready') readyEpochs.add(event.epoch);
    if (event.type === 'voice.task.result') results.set(event.payload.runId, Date.now());
    const entry = event.payload?.entry;
    if (entry?.role !== 'assistant' || typeof entry.text !== 'string') return;
    if (readback.expected?.test(entry.text)) readback.receivedAt = Date.now();
    if (entry.text.includes('?')) latestQuestionAt = Date.now();
    if (/\borchid\b/i.test(entry.text) && !receiptAt) receiptAt = Date.now();
  });

  await page.goto(frontend + '/conversations/' + conversation.value.id);
  await page.waitForSelector('button[aria-label="Start voice call"]');
  if (scenario === 'reconnect') await page.evaluate('OrderMic.disconnectOnCartReceipt()');
  await page.click('button[aria-label="Start voice call"]');
  const modelSelector = 'select[aria-label="Voice model"]';
  await page.waitForSelector(modelSelector + ' option[value=' + JSON.stringify(acceptanceVoiceModelId) + ']', { timeout: 60000 });
  assert.deepEqual(await page.select(modelSelector, acceptanceVoiceModelId), [acceptanceVoiceModelId]);
  await page.locator('.voice-call-modal .modal-footer button.btn-success').click();
  await page.locator('.voice-call-status-pill').filter(status => status.textContent === 'Ready').setTimeout(60000).wait();
  await until(() => microphoneFrames >= 3 ? true : undefined, 'microphone frames from the React client');
  // Let the newly opened synthetic microphone stream establish its silence floor before speaking.
  await delay(1000);
  if (warmEmptyCart) {
    const empty = /\b(?:(?:your|the) (?:pickup )?cart(?: is|['’]s) (?:currently )?empty|(?:zero|0|no) (?:regular )?tacos)\b/i;
    readback.expected = empty;
    await page.evaluate('OrderMic.armPlayback()');
    await say(0);
    const read = await until(async () => (await trace(fixture)).find(mark => mark.stage === 'cart-read' && mark.quantity === 0), 'empty cart read');
    assert(read.runId);
    await until(() => results.get(read.runId!), 'saved cart read');
    const result = await fixture.request('/runs/' + read.runId + '/result');
    assert.equal(result.status, 200, 'The warm-up read must produce a saved Run result');
    assert.partialDeepStrictEqual(result.value, {
      runId: read.runId,
      status: 'completed',
      message: { content: [{
        type: 'tool_invocation', functionName: 'read_taco_cart', status: 'completed',
        displayResult: { value: { quantity: 0, withoutCheese: 0, revision: 0 } }
      }] }
    });
    await waitForReadback(readback, read.at);
    const rendered = await page.evaluate('OrderMic.firstPlayback()') as Parameters<typeof renderedConfirmation>[0];
    await renderedConfirmation(rendered, new RegExp('^(?:' + empty.source + ')', 'i'), read.at);

    return measureWarmEdits(page, fixture, inputs.slice(warmInputStart), results, readback, [], record);
  }

  const orderStart = Date.now();
  const orderEnd = await say(0);
  const initialResponse = await until(async () => {
    const marks = await trace(fixture);
    const added = marks.find(mark => mark.stage === 'cart-updated' && mark.quantity === 2);
    if (added) return added;

    if (latestQuestionAt >= orderStart && marks.some(mark => mark.stage === 'decision-clarify'))
      return 'clarification' as const;
  }, 'cart update or spoken clarification');
  let added = initialResponse;
  if (added === 'clarification') {
    await say(4);
    added = await until(async () => (await trace(fixture)).find(mark => mark.stage === 'cart-updated' && mark.quantity === 2), 'two tacos after clarification');
  }
  await page.waitForSelector('output[data-resource="cart"][data-revision="1"]');
  const visibleAt = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByName('cart-visible-1')[0].startTime);
  assert.match(await page.$eval('output[data-resource="cart"]', node => node.textContent ?? ''), /^2 tacos/);
  if (scenario === 'reconnect') {
    await until(() => readyEpochs.size === 2 ? true : undefined, 'a replacement voice epoch');
    const edits = (await trace(fixture)).filter(mark => mark.stage === 'cart-updated');
    assert.deepEqual(edits.map(mark => mark.quantity), [2]);

    return;
  }
  const cartRun = added.runId;
  assert(cartRun);
  await until(() => results.get(cartRun), 'saved cart result');
  await page.waitForFunction('OrderMic.outputActive()');
  if (warm) return measureWarmEdits(page, fixture, inputs.slice(warmInputStart), results, readback, [2], record);
  await delay(220);
  await page.waitForFunction('OrderMic.outputActive()');
  const correctionEnd = await say(1);
  const corrected = await until(async () => (await trace(fixture)).find(mark => mark.stage === 'cart-updated' && mark.quantity === 1), 'corrected cart');
  const correctionRun = corrected.runId;
  assert(correctionRun);
  await until(() => results.get(correctionRun), 'saved correction');
  await page.waitForSelector('output[data-resource="cart"][data-revision="2"]');
  assert.match(await page.$eval('output[data-resource="cart"]', node => node.textContent ?? ''), /^1 taco\./);
  await delay(1000);
  await page.evaluate('OrderMic.waitForQuiet()');

  const checkoutStart = Date.now();
  await say(2);
  const checkoutRun = await until(async () => {
    const runs = await fixture.request('/runs?conversationId=' + conversation.value.id);
    for (const run of runs.value.runs as Array<{ id: string }>) {
      const recovery = await fixture.request('/runs/' + run.id + '/recovery');
      if (recovery.value.pendingApproval) return run.id;
    }
  }, 'persisted checkout approval');
  await until(() => latestQuestionAt > checkoutStart ? true : undefined, 'spoken approval question');
  await page.evaluate('OrderMic.waitForQuiet()');
  assert(!(await trace(fixture)).some(mark => mark.stage === 'checkout'));

  if (reject) {
    const conditionalEnd = await say(5);
    await until(async () => (await trace(fixture)).find(mark => mark.at >= conditionalEnd && mark.stage.startsWith('decision-')), 'review of conditional consent');
    const recovery = await fixture.request('/runs/' + checkoutRun + '/recovery');
    assert(recovery.value.pendingApproval, 'Conditional speech must leave checkout awaiting a decision');
    assert(!(await fixture.readEventSnapshot(checkoutRun)).includes('event: approval.approved'));
    assert(!(await trace(fixture)).some(mark => mark.stage === 'checkout'));
  }

  const decisionEnd = await say(3);
  if (reject) {
    await until(async () => {
      const events = await fixture.readEventSnapshot(checkoutRun);
      return /event: (approval\.rejected|run\.cancelled)/.test(events) ? true : undefined;
    }, 'durable rejection or cancellation');
  } else {
    await until(() => receiptAt > decisionEnd ? true : undefined, 'checkout receipt in the live assistant caption');
    assert((await fixture.readEventSnapshot(checkoutRun)).includes('event: approval.approved'));
  }

  const effects = (await trace(fixture)).filter(mark => ['checkout', 'cart-updated'].includes(mark.stage));
  assert.deepEqual(effects.map(mark => [mark.stage, mark.quantity]), [
    ['cart-updated', 2], ['cart-updated', 1], ...(reject ? [] : [['checkout', 1]])
  ]);
  if (!reject) {
    assert.equal(effects[2].runId, checkoutRun);
    assert((await trace(fixture)).some(mark => mark.stage === 'readback-new'), 'A missing provider handoff must recover the correction');
    const checkoutAt = effects[2].at;
    const marks = await trace(fixture);
    const approval = marks.find(mark => mark.stage === 'decision-approve' && mark.at >= checkoutStart && mark.at <= checkoutAt);
    const reviewStart = approval && marks.filter(mark => mark.stage === 'resolver' && mark.at >= checkoutStart && mark.at <= approval.at).at(-1);
    const resultAt = results.get(checkoutRun);
    assert(approval && reviewStart && resultAt);

    console.info({
      orderNeededClarification: initialResponse === 'clarification',
      orderToVisibleCartMs: visibleAt - orderEnd,
      orderToHandlerMs: added.at - orderEnd,
      correctionToHandlerMs: corrected.at - correctionEnd,
      consentToHandlerMs: checkoutAt - decisionEnd,
      consentInterpretationMs: approval.at - reviewStart.at,
      approvalDecisionToHandlerMs: checkoutAt - approval.at,
      handlerToClientResultMs: resultAt - checkoutAt,
      resultToReceiptCaptionMs: receiptAt - resultAt,
      consentToReceiptCaptionMs: receiptAt - decisionEnd
    });
  }
}

trial('Spoken drive-through orders in the React client', function () {
  this.timeout(420000);

  it('compares first decisions on committed cart state', async function () {
    const key = process.env.OPENAI_API_KEY;
    assert(key);
    const dir = await mkdtemp(join(tmpdir(), 'gaia-cart-decisions-'));
    const report = join(dir, 'decisions.json');
    const budget = join(dir, 'requests.json');
    let fixture: Fixture | undefined;
    try {
      await writeFile(budget, JSON.stringify({ limit: cartDecisionRequestCount, physicalRequests: 0, reservedOutputTokens: 0 }));
      fixture = await startSubagentBackendFixture({ liveProvider: 'openai', model, modelRequestLimit: cartDecisionRequestCount,
        startupTimeoutMs: 300000, providerEnvironment: { OPENAI_API_KEY: key, OPENAI_ORDER_DECISION_REPORT: report,
          ...(process.env.GAIA_CART_BENCHMARK_CATALOG && { OPENAI_ORDER_DECISION_CATALOG: resolve(process.env.GAIA_CART_BENCHMARK_CATALOG) }),
          OPENAI_UNIFIED_QUALIFICATION_BUDGET_PATH: budget } });
      const results = JSON.parse(await readFile(report, 'utf8')) as Array<{ model: string; correct: boolean }>;
      console.table(results);
      assert.equal(results.length, cartDecisionRequestCount);
      const reference = results.filter(row => row.model === model);
      assert(reference.length && reference.every(row => row.correct), 'The reference configuration lost a cart distinction');
    } finally {
      await fixture?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  const sessions = Number(process.env.GAIA_CART_LATENCY_SESSIONS ?? 1);
  assert(Number.isInteger(sessions) && sessions >= 1 && sessions <= 40);
  const samples: WarmSample[] = [];
  after(() => {
    const enforce = process.env.GAIA_ENFORCE_CART_LATENCY === 'true';
    const expected = sessions * warmEdits.length;
    if (!samples.length) {
      if (enforce) assert.fail(`No verified edits out of ${expected} planned`);
      return;
    }
    const visible = latencySummary(samples.map(row => row.toVisibleMs));
    const spoken = latencySummary(samples.map(row => row.toUsefulSpeechMs));
    console.info({
      verifiedEdits: samples.length, plannedEdits: expected,
      medianVisibleMs: visible.median, medianUsefulSpeechMs: spoken.median,
      ...(samples.length >= 20 && { observedP95VisibleMs: visible.p95, observedP95UsefulSpeechMs: spoken.p95 })
    });
    if (enforce) {
      assert(sessions >= 20 && samples.length === expected, 'Collect all trials across at least twenty warm sessions');
      assert(visible.median <= 1000 && visible.p95 <= 2000, 'Warm visible cart latency exceeds its target');
    }
  });
  for (const scenario of ['confirm', 'reject', 'reconnect', ...Array.from({ length: sessions }, (_, i) => 'warm ' + (i + 1))]) {
    const warm = scenario.startsWith('warm');
    const names: Record<string, string> = { confirm: 'corrects the cart and confirms one checkout', reject: 'refuses checkout',
      reconnect: 'recovers a missed cart commit after reconnect without repeating the edit' };
    it(names[scenario] ?? 'measures warm cart edits, session ' + scenario.slice(5), async () => {
      const key = process.env.OPENAI_API_KEY;
      assert(key, 'Set OPENAI_API_KEY to run paid voice acceptance');
      const root = fileURLToPath(new URL('../../../../../apps/frontend/', import.meta.url));
      const dir = await mkdtemp(join(tmpdir(), 'gaia-drive-through-'));
      const server = await createServer({ root, configFile: join(root, 'vite.config.ts'),
        server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' });
      let fixture: Fixture | undefined;
      let browser: Awaited<ReturnType<typeof puppeteer.launch>> | undefined;
      try {
        await server.listen();
        const address = server.httpServer?.address();
        assert(address && typeof address !== 'string');
        const frontend = 'http://127.0.0.1:' + address.port;
        const budget = join(dir, 'requests.json');
        const limit = warm ? 32 : 24;
        await writeFile(budget, JSON.stringify({ limit, physicalRequests: 0, reservedOutputTokens: 0 }));
        fixture = await startSubagentBackendFixture({ frontendBaseUrl: frontend, driveThroughCart: true, suppressCartCorrectionHandoff: scenario === 'confirm',
          spokenToolEffort: 'low', liveProvider: 'openai', model, modelRequestLimit: limit, startupTimeoutMs: 300000,
          providerEnvironment: { OPENAI_API_KEY: key, OPENAI_UNIFIED_QUALIFICATION_BUDGET_PATH: budget,
            ...(process.env.GAIA_CART_BENCHMARK_CATALOG && { OPENAI_ORDER_DECISION_CATALOG: resolve(process.env.GAIA_CART_BENCHMARK_CATALOG) }) },
          liveVoice: { openaiApiKey: key, profile: 'voice-ws', sessionMs: 120000 } });
        browser = await puppeteer.launch({ headless: true,
          args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'] });
        const page = await browser.newPage();
        try {
          await exercise(page, fixture, frontend, dir, scenario, row => samples.push(row));
        } catch (error) {
          console.error('Drive-through trace', await trace(fixture));
          console.error('Call display', await page.evaluate('document.body.innerText.slice(-1800)').catch(() => undefined));
          throw error;
        }
      } finally {
        await browser?.close();
        await fixture?.close();
        await server.close();
        await rm(dir, { recursive: true, force: true });
      }
    });
  }
});
