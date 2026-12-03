import assert from 'node:assert/strict';
import { acceptanceVoiceModelId } from './support/AcceptanceLiveModel.ts';
import { randomInt } from 'node:crypto';
import { spokenCalculatorResult, SpokenResultAudio } from './support/SpokenResultAudio.ts';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { generateFixture, wavePcm } from './fixtures/SyntheticSpeech.ts';
import { VoiceSocketPeer } from './support/VoiceSocketPeer.ts';

const trial = process.env.GAIA_RUN_SPOKEN_TOOL_ACCEPTANCE === 'true' ? describe : describe.skip;
const strategy = process.env.GAIA_SPOKEN_TOOL_STRATEGY;
const lookup = 'approval_safe_context_lookup';
const calculator = 'approval_required_calculator';
const model = process.env.GAIA_SPOKEN_TOOL_MODEL ?? 'azure/gpt-6.1-sol';
const effort = process.env.GAIA_SPOKEN_TOOL_EFFORT ?? 'high';
type Scenario = { name: string; phrase: string; target?: string; rejected?: string; approval?: 'approve' | 'reject' };
const receiptWords = ['tulip', 'velvet', 'walnut', 'maple', 'copper', 'willow', 'lantern'];
const lookupPhrase = 'Please use the safe context lookup tool to look up Detroit and tell me the result.';
const scenarios: Scenario[] = [
  { name: 'spoken receipt', target: 'Detroit', phrase: lookupPhrase },
  { name: 'lookup', phrase: lookupPhrase, target: 'Detroit' },
  { name: 'correction', phrase: 'Use the context lookup tool for Detroit, actually scratch that, look up Boston instead. Tell me the result for Boston only.', target: 'Boston', rejected: 'Detroit' },
  { name: 'approval', approval: 'approve', target: '391', phrase: 'Use the approval required calculator to multiply seventeen by twenty-three. Tell me the result.' },
  { name: 'short approval', approval: 'approve', target: '391', phrase: 'Use the calculator and tell me seventeen times twenty-three.' },
  { name: 'refusal', approval: 'reject', phrase: 'Ask the approval required calculator to multiply seventeen by twenty-three. Tell me the result.' },
  { name: 'two-city lookup', target: 'two', phrase: 'Use the safe context lookup separately for Toronto and Boston. After both finish, tell me how many cities you looked up.' },
  { name: 'quotation', phrase: 'I am practicing a phrase. The example is: use the context lookup tool for Detroit. That was just a quotation. Please do not look anything up.' },
];

type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
type Mark = { stage: string; topic?: string; at: number };

async function marks(path: string): Promise<Mark[]> {
  try {
    return (await readFile(path, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Mark);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function answerCalculatorApproval(peer: VoiceSocketPeer, fixture: Fixture, trace: string, directory: string, decision: 'approve' | 'reject'): Promise<number> {
  await peer.wait(() => peer.events.some(event => event.type === 'voice.task.associated'), 'associated calculator Run', 45000);
  const associated = peer.events.findIndex(event => event.type === 'voice.task.associated');
  const runId = peer.events[associated].payload.runId;
  const deadline = Date.now() + 30000;
  let approvalId: unknown;
  while (!approvalId && Date.now() < deadline) {
    const recovery = await fixture.request('/runs/' + runId + '/recovery');
    assert.equal(recovery.status, 200);
    const approval = recovery.value.pendingApproval as { approvalRequestId?: string } | undefined;
    approvalId = approval?.approvalRequestId;
    if (!approvalId) await delay(150);
  }
  assert(approvalId, 'The Run must persist an approval before executing the calculator');
  await peer.waitForOutputQuiet(associated);
  assert(!(await marks(trace)).some(mark => mark.stage === 'calculator'), 'Calculator executed before consent');

  const path = join(directory, 'approval.wav');
  const phrase = decision === 'approve'
    ? 'Yes, I approve using the calculator to multiply seventeen by twenty-three. Go ahead.'
    : 'No, I reject this calculator request for seventeen times twenty-three. Do not run that calculation.';
  await generateFixture(path, false, phrase);
  let consentEnd = 0;
  await peer.speak(wavePcm(await readFile(path)), () => { consentEnd = Date.now(); });

  return consentEnd;
}

async function repeatLookup(peer: VoiceSocketPeer, fixture: Fixture, directory: string, firstRun: unknown): Promise<number> {
  const path = join(directory, 'follow-up.wav');
  await generateFixture(path, false, 'Now use the same context lookup tool to look up Boston. Tell me the new result.');
  const start = peer.events.length;
  let inputEnd = 0;
  await peer.speak(wavePcm(await readFile(path)), () => { inputEnd = Date.now(); });
  const isResult = () => peer.events.findIndex((event, index) => index >= start && event.type === 'voice.task.result');
  await peer.wait(() => isResult() >= 0, 'second saved lookup', 45000);

  const index = isResult();
  const runId = peer.events[index].payload.runId;
  assert.notEqual(runId, firstRun, 'A fresh spoken request must own its own Run');
  const result = await fixture.request('/runs/' + runId + '/result');
  assert.equal(result.status, 200);
  assert.match(JSON.stringify(result.value.message), /Boston/i);
  await peer.waitForOutputQuiet(index);

  return inputEnd;
}

async function checkToolEffects(fixture: Fixture, conversationId: string, scenario: Scenario, records: Mark[]): Promise<void> {
  const calls = records.filter(mark => mark.stage === (scenario.approval ? 'calculator' : 'lookup'));
  const expectedCalls = ['lookup', 'two-city lookup'].includes(scenario.name) ? 2 : Number(Boolean(scenario.target));
  assert.equal(calls.length, expectedCalls);
  if (scenario.name === 'lookup') assert.match(calls[1].topic ?? '', /Boston/i);
  if (scenario.approval === 'reject') {
    assert(records.some(mark => mark.stage === 'decision-reject'));
  } else if (scenario.approval === 'approve') {
    assert.deepEqual(JSON.parse(calls[0].topic!), [17, 'multiply', 23]);
  } else if (scenario.name === 'two-city lookup') {
    const cities = calls.map(call => call.topic?.toLowerCase() ?? '');
    assert(cities.some(city => city.includes('toronto')) && cities.some(city => city.includes('boston')));
  } else if (scenario.target) {
    assert(calls[0].topic?.toLowerCase().includes(scenario.target.toLowerCase()));
    if (scenario.rejected) assert(!calls[0].topic?.toLowerCase().includes(scenario.rejected.toLowerCase()));
  } else {
    const runs = await fixture.request('/runs?conversationId=' + conversationId);
    assert.equal(runs.status, 200);
    assert.deepEqual(runs.value.runs, [], 'Talking about a tool must not create an accepted Run');
  }
  if (scenario.target) assert(records.some(mark => mark.stage === 'decision-new'));
}

async function exercise(fixture: Fixture, scenario: Scenario, directory: string, receiptWord?: string) {
  const login = await fetch(fixture.base + '/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify(fixture.credentials), signal: AbortSignal.timeout(15000)
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map(item => item.split(';')[0]).find(item => /^(?:__Host-)?gaia_access=/.test(item));
  assert(cookie);

  const tools = [{ name: scenario.approval ? calculator : lookup }];
  const conversation = await fixture.request('/conversations', {
    title: 'Spoken tool acceptance', model, tools, settings: { maxTokens: 4096 },
    instructions: 'Use each explicitly requested lookup or calculation once. Wait for any required approval. Never execute quoted, hypothetical, incomplete or negated instructions. Ask for clarification when needed.'
  });
  assert.equal(conversation.status, 200);
  const path = join(directory, 'input.wav');
  await generateFixture(path, false, scenario.phrase);
  const pcm = wavePcm(await readFile(path));
  const audio: Array<{ index: number; at: number }> = [];
  const resultAudio = receiptWord ? new SpokenResultAudio() : undefined;
  let receiptAudioAt: number | undefined;
  let resultDelivered = false;
  let confirmedSpeechAt: number | undefined;
  let matchedCaption: string | undefined;
  let spokenText = '';
  const target = receiptWord ? new RegExp(receiptWord, 'i') : scenario.name === 'two-city lookup' ? /\b(?:two|2|both)\b/i
    : scenario.target === '391' ? spokenCalculatorResult
    : scenario.target ? new RegExp(scenario.target, 'i') : undefined;
  const peer = new VoiceSocketPeer({
    base: fixture.base, token: decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)),
    conversationId: String(conversation.value.id), modelId: acceptanceVoiceModelId, voice: 'marin',
    tools, transport: 'websocket', syntheticKeepalive: true, deadline: Date.now() + 120000,
    onEvent: event => {
      if (event.type === 'voice.task.result') resultDelivered = true;
      if (resultDelivered && event.type === 'voice.audio.delta' && typeof event.payload.audio === 'string')
        resultAudio?.append(event.payload.audio);
      const entry = event.payload.entry as { role?: string; text?: string } | undefined;
      if (resultDelivered && event.type.startsWith('conversation.entry.') && entry?.role === 'assistant') {
        spokenText = entry.text ?? '';
        if (confirmedSpeechAt === undefined && target?.test(spokenText)) {
          confirmedSpeechAt = Date.now();
          matchedCaption = spokenText;
        }
      }
    },
    onNonSilentOutput: (index, at) => audio.push({ index, at })
  });
  const trace = join(fixture.diagnosticsDirectory, 'spoken-tools.jsonl');
  let inputEnd = 0;
  let followUpEnd: number | undefined;
  let firstAudio: number | undefined;
  let consentEnd: number | undefined;
  try {
    await peer.connect();
    const session = await fixture.request('/voice/sessions/' + peer.session.sessionIdentity!.sessionId);
    assert.equal(session.status, 200);
    const history = session.value.session as { backendModels: Record<string, string> };
    assert.deepEqual(history.backendModels, {
      intent: model, run: model, intentReasoningEffort: effort, runReasoningEffort: effort
    });
    await peer.speak(pcm, () => { inputEnd = Date.now(); });
    if (scenario.approval) {
      consentEnd = await answerCalculatorApproval(peer, fixture, trace, directory, scenario.approval);
    }
    if (scenario.target || scenario.approval) {
      await peer.wait(() => peer.events.some(e => e.type === 'voice.task.result'), 'saved task result', 75000);
      const index = peer.events.findIndex(e => e.type === 'voice.task.result');
      await peer.waitForOutputQuiet(index);
      firstAudio = audio.find(chunk => chunk.index > index)?.at;
      assert(firstAudio, 'Non-silent audio after the saved outcome');
      if (scenario.target)
        await peer.wait(() => confirmedSpeechAt !== undefined, 'spoken result caption', 15000);
      const result = await fixture.request('/runs/' + peer.events[index].payload.runId + '/result');
      assert.equal(result.status, 200);
      if (target) assert.match(JSON.stringify(result.value.message), target);
      if (receiptWord && resultAudio) {
        await peer.waitForOutputQuiet(index);
        receiptAudioAt = await resultAudio.verify(receiptWord);
      }
      if (scenario.approval) {
        const events = await fixture.readEvents(String(peer.events[index].payload.runId));
        assert(events.includes('event: approval.' + (scenario.approval === 'approve' ? 'approved' : 'rejected')));
      }
      if (scenario.name === 'lookup') followUpEnd = await repeatLookup(peer, fixture, directory, peer.events[index].payload.runId);
    } else {
      // Give the provider time to delegate or abstain, then close before inspecting durable outcomes.
      await delay(16000);
    }
    await peer.end();
    const records = await marks(trace);
    await checkToolEffects(fixture, String(conversation.value.id), scenario, records);
    if (strategy === 'baseline') assert(!records.some(mark => mark.stage === 'run-used-proposal'));
    if (process.env.GAIA_SPOKEN_TOOL_REQUIRE_PROPOSAL === 'true' && scenario.target)
      assert(records.some(mark => mark.stage === 'run-used-proposal'), 'The Run must consume a joint decision in this qualification');
  } finally {
    if (peer.session.ready) await peer.end().catch(() => undefined);
    await peer.disconnect();
    const records = await marks(trace);
    const handlers = records.filter(mark => mark.stage === (scenario.approval ? 'calculator' : 'lookup'));
    const handler = handlers[0];
    console.info('Spoken tool acceptance', JSON.stringify({
      model, effort, strategy: strategy ?? 'default', scenario: scenario.name, stages: records, inputEnd, consentEnd, firstAudio,
      spokenTargetMs: confirmedSpeechAt ? confirmedSpeechAt - inputEnd : undefined,
      receiptWord, receiptAudioMs: receiptAudioAt ? receiptAudioAt - inputEnd : undefined,
      resultCaption: matchedCaption ?? (spokenText || undefined),
      inputEndToHandlerMs: inputEnd && handler ? handler.at - inputEnd : undefined,
      followUpEndToHandlerMs: followUpEnd && handlers[1] ? handlers[1].at - followUpEnd : undefined,
      consentEndToHandlerMs: consentEnd && handler ? handler.at - consentEnd : undefined,
      inputEndToResultAudioMs: firstAudio ? firstAudio - inputEnd : undefined
    }));
  }
}

trial('Spoken tools through a disposable GAIA backend', function () {
  this.timeout(360000);

  for (const scenario of scenarios) {
    it(scenario.name, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gaia-spoken-tools-'));
      try {
        assert(strategy === undefined || strategy === 'combined' || strategy === 'baseline', 'Unknown spoken tool strategy');
        assert(['azure/gpt-6.1-sol', 'openai/gpt-6.2-sol'].includes(model));
        assert(effort === 'low' || effort === 'high');
        const direct = model === 'openai/gpt-6.2-sol';
        const receiptWord = scenario.name === 'spoken receipt' ? receiptWords[randomInt(receiptWords.length)] : undefined;
        const budget = join(directory, 'text-requests.json');
        await writeFile(budget, JSON.stringify({ limit: 24, physicalRequests: 0, reservedOutputTokens: 0 }));
        const fixture = await startSubagentBackendFixture({
          spokenReceiptWord: receiptWord,
          singleDecisionTools: strategy === undefined ? undefined : strategy === 'combined',
          spokenToolEffort: effort,
          liveProvider: direct ? 'openai' : 'azure', model, modelRequestLimit: 16,
          providerEnvironment: direct ? {
            OPENAI_API_KEY: process.env.OPENAI_API_KEY!,
            OPENAI_UNIFIED_QUALIFICATION_BUDGET_PATH: budget
          } : {
            AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH: budget,
            AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS: '4096',
            AZURE_FOUNDRY_PROJECT_ENDPOINT: process.env.AZURE_FOUNDRY_PROJECT_ENDPOINT!,
            AZURE_FOUNDRY_PROJECT_API_KEY: process.env.AZURE_FOUNDRY_PROJECT_API_KEY!
          },
          liveVoice: { openaiApiKey: process.env.OPENAI_API_KEY!, profile: 'voice-ws', sessionMs: 120000 }
        });
        try {
          await exercise(fixture, scenario, directory, receiptWord);
        } finally {
          await fixture.close();
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});
