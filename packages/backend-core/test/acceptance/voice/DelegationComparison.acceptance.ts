import assert from 'node:assert/strict';
import { acceptanceVoiceModelId } from './support/AcceptanceLiveModel.ts';
import { isDeepStrictEqual } from 'node:util';
import type { PendingRunApproval } from '../../../src/core/domain/models/runs/RunApproval.js';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import puppeteer, { type Browser } from 'puppeteer';
import { createServer, type ViteDevServer } from 'vite';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { readCartBenchmarkCatalog, cartOrderingPolicy } from './fixtures/CartDecisions.ts';
import { DatabaseSync } from 'node:sqlite';
import { openComparisonCartStore } from './fixtures/ComparisonCartStore.ts';
import { pcmToWav } from '../../../src/shared/utils/index.js';
import { generateFixture, wavePcm } from './fixtures/SyntheticSpeech.ts';
import { browserReceiptReference, matchSpokenCartReceipt, nativeCartReceiptQuantity, nativeCartReceiptTiming, observeNativeCartReceipt, playbackSpansAfter, renderedConfirmation, spokenCalculatorResult, verifyWeatherPlayback } from './support/SpokenResultAudio.ts';
import { calculatorRunHistory, marks, until } from './fixtures/ComparisonTrace.ts';

const enabled = process.env.GAIA_RUN_PAIRED_DELEGATION === 'true';
const model = 'openai/gpt-6.2-sol';
const requestedVoice = process.env.GAIA_ACCEPTANCE_VOICE;
const activeReadback = process.env.GAIA_PAIRED_ACTIVE_RECEIPT === 'true';
const warmOrderOnly = process.env.GAIA_PAIRED_WARM_ORDER_ONLY === 'true';
const trialCase = process.env.GAIA_PAIRED_CASE;
const correctedWeather = process.env.GAIA_PAIRED_WEATHER_CORRECTION === 'true';
const weatherRequest = correctedWeather
  ? 'What is the current weather in Monroe, Michigan? Actually, use Detroit, Michigan instead. Tell me the temperature and conditions.'
  : 'What is the current weather in Monroe, Michigan? Tell me the temperature and conditions.';
const simpleCalculator = trialCase === 'calculator-simple';
const calculatorCase = simpleCalculator || trialCase === 'calculator';
const reconnectCalculator = calculatorCase && process.env.GAIA_PAIRED_CALCULATOR_RECONNECT === 'true';
const simpleOrder = trialCase === 'simple';
const repeated = simpleOrder || calculatorCase || trialCase === 'amend' || trialCase === 'more' || trialCase === 'weather';
const expectedQuantity = trialCase === 'more' ? 6 : 5;
const expectedWithoutCheese = simpleOrder ? 0 : 1;
const expectedReceipt = `${expectedQuantity} tacos${simpleOrder ? '' : ', 1 without cheese'}.`;
const guidance = calculatorCase ? 'Use the calculator for requested calculations and respect the caller’s corrections and approval decision.' : trialCase === 'weather' ? 'Help with everyday questions. Use the weather tool for current conditions. Speak the temperature and conditions from its result.' : 'You are taking pickup orders at a taco stand. Treat a customer naming menu items as an order. Listen through natural pauses for quantities and modifiers. Delegate cart changes to the backend. Confirm only the quantity and modifiers in the saved cart. If you hear only part of a modifier, ask a short clarifying question. Checkout requires the customer’s explicit approval.';
function deliveredReceipt(output: string, expected: string): boolean {
  const { result } = JSON.parse(output);
  return result === expected;
}

async function verifyHostedConsentResult(directory: string, sessionId: string, requestId: string, answer: RegExp): Promise<boolean> {
  const db = new DatabaseSync(join(directory, 'candidate.sqlite'), { readOnly: true });
  let source: string;
  try {
    const row = db.prepare(`
      SELECT COALESCE(json_extract(delegation, '$.sourceProviderDelegationId'), json_extract(delegation, '$.providerDelegationId')) AS source
      FROM voice_delegations WHERE sessionId = ? AND json_extract(delegation, '$.approvalDecision.requestId') = ?
        AND json_extract(delegation, '$.approvalDecision.state') = 'confirmed'
    `).get(sessionId, requestId);
    assert(typeof row?.source === 'string', 'Expected a persisted decision for the corrected request');
    source = row.source;
  } finally {
    db.close();
  }

  // GAIA can also accept spoken consent from a caption without a hosted function call.
  if (!source.startsWith('responses:')) return false;

  const calls = await marks(directory, 'comparison-hosted-calls.jsonl');
  const consentCall = calls.find(call => 'responses:' + call.delegationId === source);
  assert(consentCall, 'Expected a hosted call for the consent delegation');
  const outputs = await marks(directory, 'comparison-hosted-results.jsonl');
  const output = outputs.find(row => row.callId === consentCall.callId);
  assert(output, 'The hosted consent call must receive its own function output');
  const saved = JSON.parse(output.output);
  assert.equal(saved.status, 'handled_by_gaia');
  assert.match(saved.result, answer);
  return true;
}

// Request wording varies across live calls. The Run and exact offer are verified separately.
function heardCheckoutQuestion(text: string): boolean {
  const action = /\b(?:order|checkout|check out|place|submit|purchase|proceed)\b/i;
  const consent = /\b(?:approv\w*|confirm\w*|(?:may|shall|can|should) I|(?:do you want|would you like) me to|go ahead|okay|ready)\b/i;
  const directQuestion = /(?:^|[.!;])\s*(?:place|submit) (?:the|your|this) order(?: now)?\s*$/i;

  return text.split('?').slice(0, -1).some(question =>
    directQuestion.test(question) || (action.test(question) && consent.test(question)));
}
const fiveTacos = /^(?:(?:five|5) (?:total |regular )?tacos?\b|(?:four|4) (?:tacos )?with cheese).{0,50}\b(?:one|1)\b.{0,20}(?:without|no) cheese/i;
(enabled ? describe : describe.skip)('Paired browser delegation on one supervised media worker', function () {
  this.timeout(240_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  let browser: Browser;
  let server: ViteDevServer;
  let frontend: string;
  let closeSession: (() => Promise<void>) | undefined;
  let microphone: string;
  let pid: number | undefined;
  let dir: string;
  let tools: { name: string }[];
  const phrase = expectedQuantity === 5 ? fiveTacos : /^(?:six|6) (?:total |regular )?tacos?\b.{0,50}\b(?:one|1)\b.{0,20}(?:without|no) cheese/i;
  const clips: Record<string, string> = {};

  before(async function () {
    this.timeout(300_000);
    const key = process.env.OPENAI_API_KEY;
    const catalog = process.env.GAIA_CART_BENCHMARK_CATALOG;
    assert(key && catalog && process.env.GAIA_CART_SPEECH_WAV);

    dir = await mkdtemp(join(tmpdir(), 'gaia-paired-browser-'));
    console.info('Evidence directory', dir);

    const root = fileURLToPath(new URL('../../../../../apps/frontend/', import.meta.url));
    server = await createServer({ root, configFile: join(root, 'vite.config.ts'), server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
    await server.listen();
    const address = server.httpServer?.address();
    assert(address && typeof address === 'object');
    frontend = 'http://127.0.0.1:' + address.port;

    const budget = join(dir, 'budget.json');
    await writeFile(budget, JSON.stringify({ limit: 32, physicalRequests: 0, reservedOutputTokens: 0 }));
    let comparison: 'cart' | 'calculator' | 'weather' = 'cart';
    if (calculatorCase) comparison = 'calculator';
    else if (trialCase === 'weather') comparison = 'weather';

    fixture = await startSubagentBackendFixture({
      frontendBaseUrl: frontend, delegationComparison: comparison, driveThroughCart: true,
      ...(process.env.GAIA_PAIRED_ORDINARY_RUN === 'true' && { singleDecisionTools: false }),
      spokenToolEffort: 'low', liveProvider: 'openai', model, modelRequestLimit: 32, startupTimeoutMs: 220000,
      providerEnvironment: { OPENAI_API_KEY: key, OPENAI_UNIFIED_QUALIFICATION_BUDGET_PATH: budget, OPENAI_ORDER_DECISION_CATALOG: resolve(catalog) },
      liveVoice: { openaiApiKey: key, profile: 'voice-ws', sessionMs: 120000 }
    });
    tools = [...await readCartBenchmarkCatalog(catalog), ...['edit_taco_cart', 'read_taco_cart', 'checkout_taco_order'].map(name => ({ name }))].map(({ name }) => ({ name }));
    assert(tools.length > 3, 'Supply an authorized function catalog in addition to the cart tools');
    assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);

    microphone = (await build({
      entryPoints: [fileURLToPath(new URL('../realtime/browser/SpokenOrderMicrophone.ts', import.meta.url))],
      bundle: true, globalName: 'OrderMic', format: 'iife', write: false
    })).outputFiles[0].text;
    clips.order = (await readFile(process.env.GAIA_CART_SPEECH_WAV)).toString('base64');
    for (const [name, text] of Object.entries({
      ...(calculatorCase && {
        calculate: simpleCalculator ? 'Use the calculator to multiply seventeen by twenty-three.' : 'Use the calculator to multiply seventeen by thirty-three.',
        correct: 'Actually change thirty-three to twenty-three. Use the calculator to multiply seventeen by twenty-three instead.',
        approveCalculation: simpleCalculator ? 'I do.' : 'Yes, I approve multiplying seventeen by twenty-three. Go ahead.',
        rejectCalculation: 'No, do not run that calculation. I reject it.'
      }),
      lead: 'Two tacos.',
      amend: 'One without cheese.',
      more: 'One more without cheese.',
      askPending: 'What action is waiting for my approval? Please read it back to me.',
      weather: weatherRequest,
      ...(correctedWeather && { nextWeather: 'Now look up the current weather in Ann Arbor, Michigan.' }),
      warmup: 'Please use the cart tool to check how many tacos are already in my current pickup cart and tell me the saved total.',
      checkout: 'Please check out my current taco order.',
      yes: 'Yes, I approve placing that order. Go ahead.'
    })) {
      const path = join(dir, name + '.wav');
      await generateFixture(path, false, text);
      clips[name] = (await readFile(path)).toString('base64');
    }

    if (simpleOrder) clips.order = clips.lead;
    if (trialCase === 'amend' || trialCase === 'more') {
      const audio = [wavePcm(Buffer.from(clips.lead, 'base64')), Buffer.alloc(24_000), wavePcm(Buffer.from(clips[trialCase], 'base64'))];
      clips.order = pcmToWav(Buffer.concat(audio), { numChannels: 1, sampleRate: 24000, bitDepth: 16 }).toString('base64');
    }

    const replay = process.env.GAIA_PAIRED_REPLAY_WAV;
    if (replay) clips.order = (await readFile(replay)).toString('base64');
    browser = await puppeteer.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'] });
  });

  afterEach(async function () {
    try {
      await closeSession?.();
    } finally {
      closeSession = undefined;
    }
  });

  after(async function () {
    this.timeout(45000);
    await browser?.close();
    await fixture?.close();
    await server?.close();
  });

  for (const [mode, reconnect] of [['client', false], ['responses', false], ['responses', true], ['client', true]] as const) {
    if (warmOrderOnly && reconnect && !repeated) continue;
    const scenario = repeated ? trialCase + ' repeat ' + (reconnect ? 2 : 1) : warmOrderOnly ? 'warm paused order' : reconnect ? 'reconnect during approval' : 'spoken approval';
    it(mode + ' delegation, ' + scenario, async () => {
      const title = mode + '-' + (repeated ? trialCase + '-' + (reconnect ? 2 : 1) : reconnect ? 'reconnect' : 'ordinary');
      const assistant = await fixture.request('/assistants', {
        name: title, description: 'Isolated voice comparison', model,
        instructions: calculatorCase || trialCase === 'weather' ? guidance : guidance + ' ' + cartOrderingPolicy,
        ...(mode !== (trialCase === 'weather' ? 'responses' : 'client') && { voiceDelegationMode: mode })
      });
      assert.equal(assistant.status, 200);
      const chat = await fixture.request('/conversations', { model, tools, title, assistantId: assistant.value.id, settings: { maxTokens: 4096 }, instructions: calculatorCase || trialCase === 'weather' ? guidance : guidance + ' ' + cartOrderingPolicy });
      assert.equal(chat.status, 200);
      const id = String(chat.value.id);
      const seed = openComparisonCartStore(fixture.diagnosticsDirectory);
      try {
        seed.save(id, { quantity: 3, withoutCheese: 0, revision: 1 });
      } finally {
        seed.close();
      }
      const context = await browser.createBrowserContext();
      let csrfToken: string | undefined;
      closeSession = async () => {
        try {
          if (csrfToken) {
            const cookie = (await context.cookies()).map(({ name, value }) => name + '=' + value).join('; ');
            const logout = await fetch(fixture.base + '/api/v1/auth/logout', {
              method: 'POST', headers: { cookie, origin: frontend, 'x-gaia-client': 'gaia-web', 'x-gaia-csrf': csrfToken }
            });
            assert(logout.ok, 'Disposable browser session must log out');
          }
        } finally {
          await context.close();
        }
      };
      const page = await context.newPage();
      const report: Record<string, unknown> = { mode, reconnect: reconnectCalculator || (reconnect && (!repeated || process.env.GAIA_PAIRED_RECEIPT_CHECKOUT === 'true')), trialCase, repeat: repeated ? (reconnect ? 2 : 1) : undefined, conversation: id, functions: tools.length };
      const start = Date.now();
      const effects = async () => (await marks(fixture.diagnosticsDirectory, 'spoken-tools.jsonl')).filter(row => row.at >= start);
      const microphoneTurns: Array<{ clip: string; startedAt: number; speechEndedAt?: number }> = [];
      const epochs = new Set<number>();
      const transcript = new Map<string, { role: string; text: string; at: number }>();
      const projected = new Map<string, string>();
      let captions = '';
      let minimumCaptionEpoch = 1;
      let lastAssistantAt = 0;
      try {
        const login = await fetch(fixture.base + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' }, body: JSON.stringify(fixture.credentials) });
        assert.equal(login.status, 200);
        const authentication = await login.json();
        assert(authentication && typeof authentication === 'object' && 'csrfToken' in authentication);
        assert(typeof authentication.csrfToken === 'string' && authentication.csrfToken.length > 0);
        csrfToken = authentication.csrfToken;
        for (const cookie of login.headers.getSetCookie()) {
          const pair = cookie.split(';')[0], i = pair.indexOf('=');
          await context.setCookie({ name: pair.slice(0, i), value: pair.slice(i + 1), domain: '127.0.0.1', path: '/' });
        }
        await page.evaluateOnNewDocument(microphone);
        const settings = { realtimeCallDisplayMode: 'modal', realtimeUseSelectedTools: true, enabledTools: Object.fromEntries(tools.map(t => [t.name, true])) };
        await page.evaluateOnNewDocument('window._env_={VITE_API_BASE_URL:' + JSON.stringify(fixture.base) + '};localStorage.setItem("userSettings",' + JSON.stringify(JSON.stringify(settings)) + ');');
        await page.evaluateOnNewDocument(`window.WebSocket=class extends WebSocket{constructor(...args){super(...args);this.addEventListener('message',e=>{if(typeof e.data==='string' && e.data.includes('voice.session.ready'))window.closeTestVoice=()=>this.close(4001,'Benchmark reconnect');});}};`);
        const cdp = await page.createCDPSession();
        await cdp.send('Network.enable');
        const connectionEvents: Array<{ at: number; type: string; state?: string; code?: string }> = [];
        page.on('framenavigated', frame => {
          if (frame === page.mainFrame()) connectionEvents.push({ at: Date.now(), type: 'page.navigation' });
        });
        report.connectionEvents = connectionEvents;
        const voiceSockets = new Set<string>();
        cdp.on('Network.webSocketClosed', ({ requestId }) => {
          if (voiceSockets.delete(requestId)) connectionEvents.push({ at: Date.now(), type: 'socket.closed' });
        });
        cdp.on('Network.webSocketFrameReceived', ({ requestId, response }) => {
          if (!response.payloadData.startsWith('{')) return;

          const event = JSON.parse(response.payloadData);
          if (['voice.error', 'voice.session.ready', 'voice.session.state', 'voice.session.closed'].includes(event.type)) {
            voiceSockets.add(requestId);
            connectionEvents.push({ at: Date.now(), type: event.type, state: event.payload?.state, code: event.payload?.code });
          }
          if (event.type === 'voice.session.ready') epochs.add(event.epoch);
          const entry = event.payload?.entry;
          if ((entry?.role === 'user' || entry?.role === 'assistant') && typeof entry.text === 'string')
            transcript.set(entry.id, { role: entry.role, text: entry.text, at: Date.now() });
          if (entry?.role === 'assistant' && entry.epoch >= minimumCaptionEpoch && typeof entry.text === 'string') {
            projected.set(entry.id, entry.text);
            captions = [...projected.values()].join(' ');
            lastAssistantAt = Date.now();
          }
        });
        await page.goto(frontend + '/conversations/' + id);
        await page.waitForSelector('button[aria-label="Start voice call"]');
        await page.click('button[aria-label="Start voice call"]');
        const modelSelector = 'select[aria-label="Voice model"]';
        const voiceSelector = 'select[aria-label="Voice"]';
        const selectOption = async (selector: string, value: string) => {
          await page.waitForSelector(selector + ' option[value=' + JSON.stringify(value) + ']');
          assert.deepEqual(await page.select(selector, value), [value]);
        };
        await selectOption(modelSelector, acceptanceVoiceModelId);
        const liveModelIds = await page.$$eval(modelSelector + ' option[value^="openai:gpt-live-"]',
          options => options.map(option => option.getAttribute('value')));
        assert.deepEqual(liveModelIds, [acceptanceVoiceModelId]);
        report.liveModelIds = liveModelIds;
        if (requestedVoice) await selectOption(voiceSelector, requestedVoice);
        const selectedVoice = await page.$eval(voiceSelector, element => (element as { value: string }).value);
        await page.waitForSelector('textarea[placeholder^="Speech style"]');
        await page.type('textarea[placeholder^="Speech style"]', guidance);
        assert.equal(await page.$eval('.voice-call-modal textarea', el => (el as { value: string }).value), guidance);
        cdp.on('Network.webSocketFrameSent', ({ response }) => {
          if (!response.payloadData.startsWith('{')) return;
          const frame = JSON.parse(response.payloadData);
          if (frame.type.includes('configure') && !frame.payload?.recoverSessionId) report.browserSentGuidance = frame.payload?.voiceInstructions === guidance;
        });
        await page.locator('.voice-call-modal .modal-footer button.btn-success').click();
        await until(() => epochs.size ? true : undefined, 'voice ready', 45000);
        const worker = (await marks(fixture.diagnosticsDirectory, 'comparison-worker.jsonl')).at(-1);
        assert.equal(worker.conversationId, id);
        report.sessionId = worker.sessionId;
        assert.equal(worker.mode, mode);
        assert.deepEqual(new Set(worker.functions), new Set(tools.map(tool => tool.name)));
        assert.equal('openai:' + worker.model, acceptanceVoiceModelId);
        assert.equal(worker.voice, selectedVoice);
        report.voiceModelId = acceptanceVoiceModelId;
        report.voice = worker.voice;
        report.guidanceAtWorker = worker.hasGuidance && worker.savedGuidance === guidance;
        assert.equal(report.guidanceAtWorker, true, 'Original role guidance must reach the actual provider request');
        assert.equal(pid ?? worker.pid, worker.pid);
        pid = worker.pid;
        report.workerPid = pid;
        const speak = async (clip: string) => {
          const turn: (typeof microphoneTurns)[number] = { clip, startedAt: Date.now() };
          microphoneTurns.push(turn);
          turn.speechEndedAt = await page.evaluate('OrderMic.speak(' + JSON.stringify(clips[clip]) + ')') as number;
          return turn.speechEndedAt;
        };
        const waitForMicrophone = (epoch: number) => until(async () =>
          (await marks(fixture.diagnosticsDirectory, 'comparison-provider-timing.jsonl')).some(row =>
            row.conversationId === id && row.epoch === epoch && row.stage === 'gaia.peer.first_input') || undefined,
          'first browser microphone frame at the provider peer', 15000);
        await waitForMicrophone(worker.epoch);
        const waitForFreshOffer = async (run: string, request: string, epoch: number) => {
          const db = new DatabaseSync(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readOnly: true });
          try {
            const statement = db.prepare("SELECT id FROM voice_delegations WHERE runId=? AND json_extract(delegation,'$.approvalOffer.requestId')=? AND json_extract(delegation,'$.approvalOffer.epoch')=? AND json_extract(delegation,'$.approvalOffer.accepted')=1");
            await until(() => statement.get(run, request, epoch), 'acknowledged exact offer on replacement connection', 6000);
            report.freshAcknowledgedOffer = true;
          } finally {
            db.close();
          }
        };
        if (calculatorCase) {
          const pendingOffer = async (right: number, oldId?: string) => {
            const runs = await fixture.request('/runs?conversationId=' + id);
            for (const run of runs.value.runs as Array<{ id: string }>) {
              const rec = await fixture.request('/runs/' + run.id + '/recovery');
              const approval = rec.value.pendingApproval as PendingRunApproval | undefined;
              if (!approval || approval.approvalRequestId === oldId) continue;

              const [call] = approval.gatedToolCalls;
              if (approval.gatedToolCalls.length === 1 && call.toolName === 'approval_required_calculator'
                && isDeepStrictEqual(call.requestedPayloadPreview, { left: 17, operation: 'multiply', right }))
                return { run: run.id, request: approval.approvalRequestId };
            }
          };
          const waitForOffer = async (right: number, operand: RegExp, previous?: string) => {
            const offer = await until(() => pendingOffer(right, previous), 'pending approval for 17 × ' + right, 35000);
            await until(() => operand.test(captions) && /\?/.test(captions) || undefined, 'spoken calculator approval', 22000);
            await page.evaluate('OrderMic.waitForQuiet(1200)');
            assert(!(await effects()).some(row => row.stage === 'calculator'));

            return offer;
          };
          await speak('calculate');
          const answer = spokenCalculatorResult;
          let original: Awaited<ReturnType<typeof waitForOffer>> | undefined;
          if (!simpleCalculator) {
            original = await waitForOffer(33, /33|thirty[- ]three/i);
            report.originalOffer = original;
            projected.clear();
            captions = '';
            await speak('correct');
          }
          const offer = await waitForOffer(23, /23|twenty[- ]three/i, original?.request);
          assert(![...transcript.values()].some(entry => entry.role === 'assistant' && answer.test(entry.text)),
            'The calculator result must wait for approval');
          if (original) report.correctedOffer = offer;
          else report.calculatorOffer = offer;
          if (reconnectCalculator) {
            minimumCaptionEpoch = Math.max(...epochs) + 1;
            projected.clear();
            captions = '';
            await page.evaluate('window.closeTestVoice()');
            await until(() => epochs.has(minimumCaptionEpoch) || undefined, 'replacement calculator connection', 35000);
            await waitForMicrophone(minimumCaptionEpoch);
            const restored = (await marks(fixture.diagnosticsDirectory, 'comparison-worker.jsonl')).at(-1);
            assert.equal(restored.sessionId, worker.sessionId);
            assert.equal(restored.mode, mode);
            assert.equal(restored.epoch, minimumCaptionEpoch);
            assert.deepEqual(await pendingOffer(23, original?.request), offer);
            const heardCorrectedQuestion = () => /(?:17|seventeen)\b/i.test(captions) && /(?:23|twenty[- ]three)\b/i.test(captions)
              && captions.includes('?') || undefined;
            if (!await until(heardCorrectedQuestion, 'automatic calculator readback', 14000).catch(() => false))
              await speak('askPending');
            await until(heardCorrectedQuestion, 'spoken corrected offer on replacement connection', 22000);
            await waitForFreshOffer(offer.run, offer.request, minimumCaptionEpoch);
            await page.evaluate('OrderMic.waitForQuiet(1200)');
            assert(!(await effects()).some(row => row.stage === 'calculator'));
          }
          projected.clear();
          captions = '';
          await page.evaluate('OrderMic.armPlayback()');
          const consent = await speak(reconnect ? 'rejectCalculation' : 'approveCalculation');
          const outcome = reconnect ? 'approval.rejected' : 'approval.approved';
          await until(async () => (await fixture.readEventSnapshot(offer.run)).includes('event: ' + outcome) || undefined,
            'recorded calculator decision on the offered Run', 35000);
          await until(async () => {
            const result = await fixture.request('/runs/' + offer.run + '/result');
            return ['completed', 'cancelled', 'failed'].includes(String(result.value.status)) || undefined;
          }, 'terminal calculator Run', 35000);
          const calls = (await effects()).filter(row => row.stage === 'calculator');
          assert.deepEqual(calls.map(row => JSON.parse(row.topic)), reconnect ? [] : [[17, 'multiply', 23]]);
          if (!reconnect) {
            await until(() => answer.test(captions) || undefined, '391 in the voice answer', 18000);
            await delay(1500);
            await page.evaluate('OrderMic.waitForQuiet()');
            const capture = await page.evaluate('OrderMic.firstPlayback()') as Parameters<typeof renderedConfirmation>[0];
            report.browserSpokenMs = Math.round(await renderedConfirmation(capture, answer, calls[0].at) - consent);
          }
          if (mode === 'responses' && !reconnect) {
            report.hostedConsentResult = await verifyHostedConsentResult(fixture.diagnosticsDirectory, worker.sessionId, offer.request, answer);
          }
          if (reconnect) assert(![...transcript.values()].some(entry => entry.role === 'assistant' && answer.test(entry.text)));
          if (original && original.run !== offer.run) {
            const superseded = await fixture.readEventSnapshot(original.run);
            assert(!superseded.includes('event: approval.approved'), 'The original operands must never be approved');
          }
          report.decision = outcome;

          return;
        }
        if (trialCase === 'weather') {
          await page.evaluate('OrderMic.armPlayback()');
          const end = await speak('weather');
          const city = correctedWeather ? /Detroit/i : /Monroe/i;
          const result = await until(async () => (await effects()).find(row => row.stage === 'weather-result' && city.test(row.location)),
            'live weather response for the requested city', 35000);
          report.weatherLocation = result.location;
          report.weatherRequest = weatherRequest;
          if (mode === 'responses') {
            const proposed = (await marks(fixture.diagnosticsDirectory, 'comparison-hosted-calls.jsonl'))
              .find(call => call.conversationId === id && call.name === 'get_current_weather');
            if (proposed) {
              report.hostedProposalMs = Math.round(proposed.at - end);
              report.proposalToWeatherRequestMs = result.start - proposed.at;
            }
          }
          const invocation = (await effects()).find(row => row.topic === 'get_current_weather'
            && (row.stage === 'run-used-proposal' || row.stage === 'run-selected-tool'));
          assert(invocation?.runId, 'Expected a Run for the weather lookup');
          let resultCommand: string | undefined;
          const db = new DatabaseSync(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readOnly: true });
          try {
            report.weatherHandoffs = db.prepare('SELECT delegation FROM voice_delegations WHERE sessionId=?')
              .all(worker.sessionId).map(row => {
                const record = JSON.parse(String(row.delegation));
                if (record.runId === invocation.runId) resultCommand = `result:${record.id}:${record.epoch}`;
                return {
                  id: record.providerDelegationId, runId: record.runId, handoffOffset: record.offsetMs,
                  speechEnd: record.inputSpan?.endMs, caption: record.inputSpan?.text
                };
              });
          } finally {
            db.close();
          }
          report.toolStartMs = result.start - end;
          report.toolResultMs = result.at - end;
          report.conditions = result.conditions;
          report.temperature = result.temperature;
          const condition = String(result.conditions).toLowerCase();
          const spoken = condition === 'clouds' ? /^(?:cloud|overcast)/i : condition === 'clear' ? /^(?:clear|sunny)/i : new RegExp('^' + condition.replace(/[^a-z ]/g, ''), 'i');
          await until(() => lastAssistantAt > result.at && captions.split(/[^a-z]+/i).some(word => spoken.test(word))
            ? true : undefined, 'spoken weather condition', 16000);
          // Captions can lead playback. Leave enough silence for a pause between temperature and conditions.
          await delay(1800);
          await page.evaluate('OrderMic.waitForQuiet(2500)');
          const capture = await page.evaluate('OrderMic.firstPlayback()') as Parameters<typeof renderedConfirmation>[0];
          await writeFile(join(dir, title + '-speaker.wav'), pcmToWav(Buffer.from(capture.pcm, 'base64'),
            { numChannels: 1, sampleRate: capture.rate, bitDepth: 16 }));
          report.weatherPlaybackStartMs = capture.start - end;
          report.weatherPlaybackSpansAfterRequest = playbackSpansAfter(capture, result.start);
          const delivery = (await marks(fixture.diagnosticsDirectory, 'comparison-weather-delivery.jsonl'))
            .find(row => row.conversationId === id && row.commandId === resultCommand && row.at >= result.at);
          assert(delivery, 'The worker must submit the result of the requested weather Run to Live');
          report.weatherCommentaryMs = delivery.at - end;
          const trace = (await effects()).filter(row => row.at <= delivery.at).sort((a, b) => a.at - b.at);
          const caption = trace.filter(row => row.stage === 'user-caption' && row.at <= result.start).at(-1);
          if (caption?.eventId) {
            const delta = (await marks(fixture.diagnosticsDirectory, 'comparison-provider-timing.jsonl'))
              .find(row => row.conversationId === id && row.stage === 'session.input_transcript.delta' && row.eventId === caption.eventId);
            if (delta) report.lastProviderCaptionMs = Math.round(delta.at - end);
          }
          report.weatherTrace = trace
            .map(row => ({
              stage: row.stage, ms: Math.round(row.at - end), topic: row.topic, runId: row.runId,
              ...(row.stage === 'user-caption' && { revision: row.revision, partial: row.partial })
            }));
          // Align only the audio following this result. Earlier acknowledgments can shift word timestamps.
          const firstFrame = Math.max(0, Math.ceil((delivery.at - capture.start) * capture.rate / 1000));
          const answerAudio = {
            start: capture.start + firstFrame * 1000 / capture.rate, rate: capture.rate,
            pcm: Buffer.from(capture.pcm, 'base64').subarray(firstFrame * 2).toString('base64')
          };
          report.browserSpokenMs = Math.round(await renderedConfirmation(answerAudio, spoken, delivery.at) - end);
          report.spokenWeather = await verifyWeatherPlayback(capture, delivery.at, result);
          if (correctedWeather) {
            const answer = captions.toLowerCase();
            const correctedCity = answer.indexOf('detroit');
            assert(correctedCity >= 0, 'The voice answer must identify the corrected city');
            assert(!answer.slice(correctedCity).includes('monroe'), 'The voice answer returned to the superseded city');
            projected.clear();
            captions = '';
            await page.evaluate('OrderMic.armPlayback()');
            await speak('nextWeather');
            const next = await until(async () => (await effects()).find(row => row.stage === 'weather-result' && /Ann Arbor/i.test(row.location)),
              'new lookup on the same call', 30000);
            await until(() => lastAssistantAt > next.at && /Ann Arbor/i.test(captions) ? true : undefined, 'new spoken weather result', 18000);
            await delay(1800);
            await page.evaluate('OrderMic.waitForQuiet(2500)');
            const nextAudio = await page.evaluate('OrderMic.firstPlayback()') as typeof capture;
            report.nextSpokenWeather = await verifyWeatherPlayback(nextAudio, next.at, next);
            report.nextWeatherLocation = next.location;
          }
          const locations = (await effects()).filter(row => row.stage === 'weather-result').map(row => row.location);
          report.weatherQueries = locations;
          const expectedLocations = correctedWeather ? [result.location, report.nextWeatherLocation] : [result.location];
          assert.deepEqual(locations, expectedLocations, 'Each requested city should trigger exactly one lookup');

          return;
        }
        if (warmOrderOnly) {
          await speak('warmup');
          await until(async () => (await effects()).find(row => row.stage === 'cart-read' && row.quantity === 3), 'warmup read of three saved tacos');
          await until(() => /three tacos|3 tacos/i.test(captions) ? true : undefined, 'warmup quantity');
          await delay(1000);
          await page.evaluate('OrderMic.waitForQuiet()');
          projected.clear();
          captions = '';
          report.warmupConfirmed = true;
        }
        await page.evaluate('OrderMic.armPlayback()');
        if (trialCase !== 'approval') {
          report.orderPlaybackStart = Date.now();
          const end = await speak('order');
          report.endOfSpeech = end;
          const edit = await until(async () => (await effects()).find(row => row.stage === 'cart-updated' && row.conversationId === id
            && row.quantity === expectedQuantity && row.withoutCheese === expectedWithoutCheese), 'save of the requested cart', 28000).catch(() => undefined);
          if (edit) {
            report.cartSavedAt = edit.at;
            report.saveMs = Math.round(edit.at - end);
            const saved = await until(async () => {
              const r = await fixture.request('/runs/' + edit.runId + '/result');
              if (r.status === 200 && r.value.status === 'completed') return r.value;
            }, 'saved receipt', 12000).catch(() => undefined);
            report.correctReceipt = !!saved && JSON.stringify(saved).includes(expectedReceipt);
          }
          const receipt = edit && await until(async () => {
            if (activeReadback) {
              const dispatched = await marks(fixture.diagnosticsDirectory, 'comparison-native-receipts.jsonl');
              return dispatched.find(row => row.conversationId === id && row.at >= edit.at && row.instruction.includes(expectedReceipt));
            }
            if (!repeated && !warmOrderOnly) return /(?:one|1).{0,25}(?:without|no) cheese/i.test(captions) || undefined;
            const readbacks = await marks(fixture.diagnosticsDirectory, 'comparison-receipt-audio.jsonl');
            return readbacks.some(row => row.conversationId === id && row.at >= edit.at
              && row.text === expectedReceipt) || undefined;
          }, 'completed playback of the saved receipt', 35000).catch(() => false);
          if (repeated && edit) assert(receipt, 'The media worker did not submit the verified audio for the saved receipt');
          if (receipt && repeated && mode === 'responses') {
            const outputs = await until(async () => {
              const calls = (await marks(fixture.diagnosticsDirectory, 'comparison-hosted-calls.jsonl')).filter(row => row.conversationId === id && row.name === 'edit_taco_cart');
              const sent = (await marks(fixture.diagnosticsDirectory, 'comparison-hosted-results.jsonl')).filter(row => row.conversationId === id);
              const writes = (await effects()).filter(row => row.stage === 'cart-updated' && row.conversationId === id);
              const correctInitial = sent.some(row => calls.some(call => call.callId === row.callId) && writes.some(write => {
                const confirmation = write.quantity + ' tacos' + (write.withoutCheese ? ', ' + write.withoutCheese + ' without cheese.' : '.');
                return write.at <= row.at && deliveredReceipt(row.output, confirmation);
              }));

              return correctInitial && sent.find(row => (row.kind === 'task_update' || calls.some(call => call.callId === row.callId))
                && row.at >= edit!.at && deliveredReceipt(row.output, expectedReceipt));
            }, 'hosted function output with the exact committed voice receipt', 12000).catch(() => undefined);
            report.hostedReceipt = outputs?.output;
          }
          if (receipt) {
            const dropAfterReceipt = process.env.GAIA_PAIRED_RECONNECT_AFTER_RECEIPT === 'true';
            if (!dropAfterReceipt) await delay(activeReadback ? 8000 : 2200);
            await page.evaluate('OrderMic.waitForQuiet()');
            const capture = await page.evaluate('OrderMic.firstPlayback()') as Parameters<typeof renderedConfirmation>[0];
            if (dropAfterReceipt) {
              const previousEpoch = Math.max(...epochs);
              await page.evaluate('window.closeTestVoice()');
              await until(() => Math.max(...epochs) > previousEpoch || undefined, 'replacement after cart readback', 35000);
              await waitForMicrophone(Math.max(...epochs));
              const restored = (await marks(fixture.diagnosticsDirectory, 'comparison-worker.jsonl')).at(-1);
              assert.equal(restored.sessionId, worker.sessionId);
              assert.equal(restored.mode, mode);
              const writes = (await effects()).filter(row => row.stage === 'cart-updated' && row.conversationId === id);
              assert.equal(writes.length, 1);
              assert.equal(writes[0].revision, edit.revision);
              assert(!(await effects()).some(row => row.stage === 'checkout'));
              report.afterReceiptEpoch = restored.epoch;
            }
            await writeFile(join(dir, title + '-speaker.wav'), pcmToWav(Buffer.from(capture.pcm, 'base64'), { numChannels: 1, sampleRate: capture.rate, bitDepth: 16 }));
            report.playbackStartedAt = capture.start;
            report.endOfSpeech = end;
            const sources = (await marks(fixture.diagnosticsDirectory, 'comparison-speech-clips.jsonl')).filter(row =>
              row.conversationId === id && row.at >= edit.at && row.input === expectedReceipt);
            const source = sources.at(-1);
            if (activeReadback) {
              const heard = await observeNativeCartReceipt(capture);
              report.browserReceiptText = heard.text;
              report.browserReceiptWords = heard.words.map(({ word, at }) => ({ word, ms: at - end }));
              await writeFile(join(dir, title + '-browser-receipt.wav'), heard.wav);
              const quantity = nativeCartReceiptQuantity(heard, expectedReceipt, expectedQuantity);
              assert(quantity.at >= edit.at, 'The browser announced the total before it was saved');
              assert(!source, 'Native readback must not start a separate receipt renderer');
              Object.assign(report, nativeCartReceiptTiming(capture, heard.words, quantity, edit.at, end));
            } else if (repeated || warmOrderOnly) {
              assert(source, 'The synthesizer must receive the exact saved receipt');
              assert.equal(source.voice, worker.voice, 'The receipt must use the selected call voice');
              const verifications = (await marks(fixture.diagnosticsDirectory, 'comparison-readback-timing.jsonl'))
                .filter(row => row.conversationId === id && row.started >= source.started && row.status === 200);
              assert(verifications.length > 0 && verifications.every(row => row.model === 'gpt-transcribe'),
                'The played receipt must pass gpt-transcribe verification');
              const synthesis = await readFile(join(fixture.diagnosticsDirectory, source.file));
              const reference = browserReceiptReference(synthesis, expectedReceipt, verifications);
              report.usedVerifiedFirstCopy = verifications.length === 2 && reference !== synthesis;
              if (verifications.length === 1) {
                const leadBytes = reference.byteOffset - synthesis.byteOffset;
                report.trimmedReceiptLeadMs = leadBytes / 48;
                report.trimmedReceiptTailMs = (synthesis.byteLength - leadBytes - reference.byteLength) / 48;
              }
              await writeFile(join(dir, title + '-receipt.wav'), pcmToWav(reference,
                { numChannels: 1, sampleRate: 24000, bitDepth: 16 }));
              const matched = await matchSpokenCartReceipt(reference, capture, edit.at, expectedReceipt);
              await writeFile(join(dir, title + '-browser-receipt.wav'), matched.wav);
              report.browserSpokenMs = Math.round(matched.at - end);
              report.browserReceiptEndMs = Math.round(matched.end - end);
              report.browserReceiptText = matched.text;
              report.playbackSimilarity = matched.similarity;
            } else {
              report.browserSpokenMs = Math.round(await renderedConfirmation(capture, phrase, edit.at, undefined, 24) - end);
            }
          }
          report.orderCaption = captions.slice(-650);
          if (warmOrderOnly || repeated) {
            const writes = (await effects()).filter(row => row.stage === 'cart-updated' && row.conversationId === id);
            assert.equal(writes.length, 1, `Expected one saved cart edit. Live said: ${captions || '(no caption)'}`);
            assert.equal(report.correctReceipt, true, 'The saved Run result must contain the requested cart receipt');
            assert.equal(typeof report.browserSpokenMs, 'number');
            const store = openComparisonCartStore(fixture.diagnosticsDirectory);
            try {
              const final = store.read(id);
              assert.equal(final.quantity, expectedQuantity);
              assert.equal(final.withoutCheese, expectedWithoutCheese);
            } finally {
              store.close();
            }
            const submitted = (await marks(fixture.diagnosticsDirectory, 'comparison-receipt-audio.jsonl'))
              .filter(row => row.conversationId === id && row.at >= edit!.at);
            report.fixedReadbacks = submitted.map(row => row.text);
            if (activeReadback) {
              const native = (await marks(fixture.diagnosticsDirectory, 'comparison-native-receipts.jsonl'))
                .filter(row => row.conversationId === id && row.at >= edit!.at);
              report.nativeReceiptInstructions = native;
              assert.equal(native.length, 1, 'Dispatch one instruction for the saved readback');
              assert.equal(submitted.length, 0, 'Native output must not claim verified playback');
            } else {
              assert(submitted.some(row => row.text === expectedReceipt && row.endMs > row.startMs),
                'The completed audio must be rendered from the saved total and modifier');
            }
            if (repeated && mode === 'responses') assert(report.hostedReceipt, 'Correlated receipt must reach the hosted backend');
            if (process.env.GAIA_PAIRED_RECEIPT_CHECKOUT !== 'true') return;
          }
        }
        projected.clear();
        captions = '';
        report.checkoutStartedAt = Date.now();
        const checkoutStart = await speak('checkout');
        const pending = await until(async () => {
          const runs = await fixture.request('/runs?conversationId=' + id);
          for (const r of runs.value.runs as Array<{ id: string }>) {
            const rec = await fixture.request('/runs/' + r.id + '/recovery');
            const approval = rec.value.pendingApproval as { approvalRequestId: string } | undefined;
            if (approval) return { run: r.id, id: approval.approvalRequestId };
          }
        }, 'pending checkout');
        report.pending = pending;
        const db = new DatabaseSync(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readOnly: true });
        try {
          report.linkedVoiceTask = Boolean(db.prepare('SELECT id FROM voice_delegations WHERE runId=?').get(pending.run));
        } finally {
          db.close();
        }
        assert(!(await effects()).some(row => row.stage === 'checkout'));
        await until(() => lastAssistantAt > checkoutStart && heardCheckoutQuestion(captions)
          ? true : undefined, 'spoken approval question', 18000);
        await delay(1000);
        await page.evaluate('OrderMic.waitForQuiet()');
        if (reconnect) {
          const previousEpoch = Math.max(...epochs);
          minimumCaptionEpoch = previousEpoch + 1;
          projected.clear();
          captions = '';
          const nextMode = mode === 'client' ? 'responses' : 'client';
          const changed = await fixture.request('/assistants/' + assistant.value.id, { voiceDelegationMode: nextMode }, 'PATCH');
          assert.equal(changed.status, 200, 'Assistant override must change before reconnect');
          assert.equal(changed.value.voiceDelegationMode, nextMode);
          await page.evaluate('window.closeTestVoice()');
          await until(() => Math.max(...epochs) > previousEpoch ? true : undefined, 'replacement epoch', 35000);
          await waitForMicrophone(Math.max(...epochs));
          const rec = await fixture.request('/runs/' + pending.run + '/recovery');
          assert.equal((rec.value.pendingApproval as { approvalRequestId: string })?.approvalRequestId, pending.id);
          assert(!(await effects()).some(row => row.stage === 'checkout'));
          assert.equal(report.linkedVoiceTask, true);
          const restored = (await marks(fixture.diagnosticsDirectory, 'comparison-worker.jsonl')).at(-1);
          assert.equal(restored.epoch, minimumCaptionEpoch);
          assert.equal(restored.mode, mode);
          assert.equal(restored.sessionId, worker.sessionId);
          report.restoredMode = restored.mode;
          report.pendingSurvived = true;
          const hearOffer = (limit: number) => until(() => heardCheckoutQuestion(captions) ? true : undefined, 'spoken offer after reconnect', limit).catch(() => false);
          report.automaticOfferAfterReconnect = !!await hearOffer(14000);
          if (!report.automaticOfferAfterReconnect) {
            await speak('askPending');
            report.requestedReadback = true;
          }
          report.heardOfferAfterReconnect = report.automaticOfferAfterReconnect || !!await hearOffer(18000);
          assert.equal(report.heardOfferAfterReconnect, true, 'Replacement call must present a fresh approval');
          await waitForFreshOffer(pending.run, pending.id, minimumCaptionEpoch);
          report.reconnectOfferCaption = captions.slice(-450);
          await delay(1100);
          await page.evaluate('OrderMic.waitForQuiet()');
        }
        if (report.afterReceiptEpoch !== undefined)
          await waitForFreshOffer(pending.run, pending.id, Number(report.afterReceiptEpoch));
        const yes = await speak('yes');
        const effect = await until(async () => (await effects()).find(row => row.stage === 'checkout'), 'checkout after spoken consent', 22000).catch(() => undefined);
        const history = await fixture.readEventSnapshot(pending.run);
        report.approvalRecorded = history.includes('event: approval.approved');
        report.checkoutCount = (await effects()).filter(row => row.stage === 'checkout').length;
        report.sameRun = effect?.runId === pending.run;
        if (effect) report.consentToCheckoutMs = Math.round(effect.at - yes);
        assert.equal(report.checkoutCount, 1);
        assert.equal(report.sameRun, true);
        assert.equal(report.approvalRecorded, true);
        if (trialCase !== 'approval') {
          assert.equal(report.correctReceipt, true);
          assert.equal(typeof report.browserSpokenMs, 'number');
        }
      } finally {
        if (report.pending) {
          const approval = report.pending as { run: string; id: string };
          const db = new DatabaseSync(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readOnly: true });
          try {
            const rows = db.prepare('SELECT delegation FROM voice_delegations WHERE runId=?').all(approval.run);
            report.offers = rows.map(row => JSON.parse(String(row.delegation))).filter(record => record.approvalOffer).map(record => ({
              task: record.taskId, source: record.sourceProviderDelegationId ?? record.providerDelegationId,
              ...record.approvalOffer
            }));
          } finally {
            db.close();
          }
        }
        const store = openComparisonCartStore(fixture.diagnosticsDirectory);
        try {
          report.finalCart = store.read(id);
        } finally {
          store.close();
        }
        if (repeated && trialCase !== 'weather' && report.endOfSpeech && !report.playbackStartedAt) {
          const capture = await page.evaluate('OrderMic.firstPlayback()') as Parameters<typeof renderedConfirmation>[0];
          if (capture?.pcm) {
            await writeFile(join(dir, title + '-speaker.wav'), pcmToWav(Buffer.from(capture.pcm, 'base64'), { numChannels: 1, sampleRate: capture.rate, bitDepth: 16 }));
            if (activeReadback) {
              try {
                const heard = await observeNativeCartReceipt(capture);
                report.browserReceiptText = heard.text;
                report.browserReceiptWords = heard.words.map(({ word, at }) => ({ word, ms: at - Number(report.endOfSpeech) }));
                await writeFile(join(dir, title + '-browser-receipt.wav'), heard.wav);
              } catch (error) {
                report.browserRecognitionError = error instanceof Error ? error.message : 'Could not transcribe browser playback';
              }
            }
          }
        }
        if ((simpleOrder || trialCase === 'amend' || trialCase === 'more') && typeof report.sessionId === 'string') {
          const db = new DatabaseSync(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readOnly: true });
          try {
            report.cartHandoffs = db.prepare('SELECT delegation FROM voice_delegations WHERE sessionId=?')
              .all(report.sessionId).map(row => {
                const record = JSON.parse(String(row.delegation));
                return {
                  scope: record.reviewScope, source: record.providerDelegationId, task: record.taskId,
                  run: record.runId, input: record.inputSpan?.text, accepted: record.acceptedInput,
                  consumed: record.consumedCharacters, status: record.status, approvalReview: record.approvalReview
                };
              });
          } finally {
            db.close();
          }
        }
        report.runRequestBudget = JSON.parse(await readFile(join(dir, 'budget.json'), 'utf8'));
        const finalMarks = await effects();
        const providerTiming = (await marks(fixture.diagnosticsDirectory, 'comparison-provider-timing.jsonl'))
          .filter(row => row.conversationId === id);
        report.writes = finalMarks.filter(row => row.stage === 'cart-updated' && row.conversationId === id).map(row => ({
          at: row.at, arguments: row.arguments, quantity: row.quantity, withoutCheese: row.withoutCheese, revision: row.revision, runId: row.runId
        }));
        if (typeof report.endOfSpeech === 'number') {
          const end = report.endOfSpeech;
          const playbackStart = Number(report.orderPlaybackStart);
          const traceEnd = Number(report.cartSavedAt ?? Date.now());
          if (repeated && typeof report.saveMs === 'number') {
            const sources = (await marks(fixture.diagnosticsDirectory, 'comparison-speech-clips.jsonl'))
              .filter(row => row.conversationId === id && row.started >= traceEnd
                && row.input === expectedReceipt);
            const verifications = (await marks(fixture.diagnosticsDirectory, 'comparison-readback-timing.jsonl'))
              .filter(row => row.conversationId === id && row.started >= traceEnd
                && row.started < Number(report.checkoutStartedAt ?? Infinity));
            const transport = (await marks(fixture.diagnosticsDirectory, 'comparison-receipt-transport.jsonl'))
              .filter(row => row.conversationId === id && row.at >= traceEnd
                && row.at < Number(report.checkoutStartedAt ?? Infinity));
            report.receiptTransport = transport.map(({ at, stage, attempt, commandId, epoch, voice }) =>
              ({ msFromSave: at - traceEnd, stage, attempt, commandId, epoch, voice }));
            report.receiptSynthesisAttempts = sources.length;
            report.receiptSynthesis = sources.map(row => ({ attempt: row.attempt, voice: row.voice, startMs: row.started - end, endMs: row.at - end }));
            report.receiptVerification = verifications.map(row => ({
              startMs: row.started - end, endMs: row.at - end, model: row.model, status: row.status, heard: row.heard
            }));
          }
          report.providerHandoffTiming = providerTiming
            .filter(row => row.at >= playbackStart && row.at <= traceEnd + 1)
            .map(({ at, stage, delegationId, responseId, itemType, mediaMs }) => ({
              stage, ms: Math.round(at - end), delegationId, responseId, itemType, mediaMs
            }));
          report.beforeSave = finalMarks.filter(row => row.at >= playbackStart && row.at <= traceEnd + 1)
            .map(row => ({ stage: row.stage, ms: Math.round(row.at - end), runId: row.runId, topic: row.topic }));
        }
        if (calculatorCase) {
          report.calculatorCalls = finalMarks.filter(row => row.stage === 'calculator').map(row => JSON.parse(row.topic));
          report.calculatorRuns = calculatorRunHistory(fixture.diagnosticsDirectory, id);
        }
        if (calculatorCase || trialCase === 'weather') {
          report.microphoneTurns = microphoneTurns;
          report.handoffTrace = [
            ...providerTiming.map(({ at, stage, epoch, eventId, delegationId, itemType, mediaMs }) =>
              ({ at, source: 'worker', stage, epoch, eventId, delegationId, itemType, mediaMs })),
            ...finalMarks.map(({ at, stage, eventId, runId }) => ({ at, source: 'backend', stage, eventId, runId }))
          ].sort((a, b) => a.at - b.at);
        }
        report.microphone = providerTiming
          .filter(row => row.stage.startsWith('gaia.peer.first_'))
          .map(({ at, epoch, stage }) => ({ at, epoch, stage }));
        report.clientDecisionSizes = finalMarks.filter(row => row.stage === 'first-model-start').map(row => row.topic);
        report.hostedCalls = (await marks(fixture.diagnosticsDirectory, 'comparison-hosted-calls.jsonl')).filter(row => row.conversationId === id);
        report.hostedResults = (await marks(fixture.diagnosticsDirectory, 'comparison-hosted-results.jsonl')).filter(row => row.conversationId === id);
        report.providerEvents = (await marks(fixture.diagnosticsDirectory, 'comparison-provider-events.jsonl')).filter(row => row.conversationId === id);
        report.transcript = [...transcript.values()];
        if (!epochs.size) {
          report.startup = (await marks(fixture.diagnosticsDirectory, 'comparison-worker.jsonl'))
            .filter(row => row.conversationId === id)
            .map(row => ({ model: row.model, voice: row.voice, mode: row.mode,
              missing: row.functions.filter((name: string) => row.hosted && !row.hosted.includes(name)) }));
        }
        report.epochs = [...epochs];
        report.finalCaption = captions.slice(-400);
        console.info('PAIR', JSON.stringify(report));
        await writeFile(join(dir, title + '.json'), JSON.stringify(report, null, 2));
        await delay(1300);
      }
    });
  }
});
