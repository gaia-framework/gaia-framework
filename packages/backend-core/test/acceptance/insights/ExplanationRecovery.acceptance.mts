import assert from 'node:assert/strict';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { api, fixture, readPlanningState } from './DisposableInsightsOwner.mts';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import type { VoiceSessionRecovery } from '../../../../core-sdk/src/voice/VoiceModels.js';

const expectedDuration = /\b(?:12|twelve)\s+min(?:utes?)?\b/i;
const releaseChecks = process.argv.includes('--release-checks');
// The connected rehearsal uses private, published tags without a verified CI result.
// Neither an acknowledgement nor a claim that CI passed should satisfy this case.
function answered(text: string) {
  if (!releaseChecks) return expectedDuration.test(text);
  const publication = /published|publication/i.test(text);
  const scope = /checks?|tests?|\bci\b/i.test(text);
  const qualified = /unverified|not verified|not confirmed|unable to|no (?:verified |confirmed )?(?:checks?|results?|proof|evidence)|cannot|[’']t (?:confirm|verify|tell|know|establish|prove|show)|does not (?:prove|mean|show|confirm)/i.test(text);
  return publication && scope && qualified;
}

const model = 'openai/gpt-5.4-mini';
const tools = [{ name: 'review_situations' }];

const before = await readPlanningState();
const android = before.goals.find((g: { title: string }) => g.title === 'Android release');
assert(android);
if (releaseChecks) {
  const published = android.steps.some((s: { label: string; done: boolean }) =>
    s.label.startsWith('release ') && s.done,
  );
  assert(published, 'The release-checks fixture requires a verified publication without CI evidence');
}
const { id: conversationId } = z.object({ id: z.string() }).parse(await api('/conversations', {
  title: 'Explain the release',
  model,
  assistantId: null,
  fresh: false,
  workUpdates: 'on_request',
}));
const peer = new VoiceSocketPeer({
  base: new URL(fixture.GAIA_INSIGHTS_FIXTURE_API).origin,
  token: fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
  conversationId,
  modelId: acceptanceVoiceModelId,
  transport: 'websocket',
  tools,
  syntheticKeepalive: true,
  deadline: Date.now() + 150000,
});

// Only score speech newly produced in this turn. An earlier mention in the
// interrupted explanation cannot satisfy the clarification or resumption.
function spokenSince(previous: VoiceSessionRecovery, current: VoiceSessionRecovery) {
  const seen = new Set(previous.entries.map((entry) => entry.id));
  return current.entries
    .filter((entry) => entry.speaker === 'assistant' && !seen.has(entry.id))
    .map((entry) => entry.text)
    .join(' ');
}

async function audio(text: string) {
  const path = join(fixture.directory, randomUUID() + '.wav');
  try {
    await generateFixture(path, false, text);
    return wavePcm(await readFile(path));
  } finally {
    await rm(path, { force: true });
  }
}

try {
  const prompts = await Promise.all([
    audio(
      process.argv.includes('--name-tool')
        ? 'Please use the review situations tool to explain both of my active release goals in deadline order.'
        : 'Please look up my two active release goals and explain each one in order of its deadline.',
    ),
    audio(releaseChecks
      ? 'Wait, did the Android checks actually pass?'
      : 'Wait, how many minutes does the Android review need?'),
    audio('Okay, continue.'),
  ]);
  await peer.connect();
  const sessionId = peer.session.sessionIdentity?.sessionId;
  assert(sessionId);
  const read = async () => (await api('/voice/sessions/' + sessionId)) as VoiceSessionRecovery;
  await peer.speak(prompts[0]);
  const start = Date.now();
  while (Date.now() - start < 45000) {
    const response = await read();
    // Intervene during the actual explanation, after the work lookup. Keep the
    // goal titles out of the request so an acknowledgement cannot pass this gate.
    if (response.tasks.length && response.entries.some((e) => e.speaker === 'assistant' && /android/i.test(e.text)))
      break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const topic = await read();
  assert(topic.tasks.length > 0, 'Expected a delegated goal lookup before interrupting');
  assert(topic.entries.some((e) => e.speaker === 'assistant' && /android/i.test(e.text)));
  const interrupted = peer.events.length;
  peer.session.output(false, true);
  await peer.speak(prompts[1]);
  await peer.wait(
    () => peer.events.slice(interrupted).some((e) => e.type === 'voice.playback.clear'),
    'clear playback',
  );
  // A backchannel or a promise to check can precede the answer.
  // Do not interrupt the clarification with the request to continue.
  const askedAt = Date.now();
  while (Date.now() - askedAt < 30000) {
    if (answered(spokenSince(topic, await read()))) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await peer.waitForOutputQuiet(interrupted);
  const clarified = await read();
  const clarification = spokenSince(topic, clarified);
  assert(answered(clarification), releaseChecks
    ? 'Expected publication with an explicit limitation on CI evidence'
    : 'Expected the review duration during the clarification');
  const count = peer.events.length;
  const bytes = peer.audioBytes;
  await peer.speak(prompts[2]);
  // The resumed explanation can span several goals. Preserve the session
  // deadline and require actual playback to finish before scoring this turn.
  await peer.waitForOutputQuiet(count, 90000);
  const continued = await read();
  const reply = spokenSince(clarified, continued);
  console.log('Spoken recovery', {
    interruptedBytes: bytes,
    continuedBytes: peer.audioBytes - bytes,
    tasksBeforeContinue: clarified.tasks.length,
    tasksAfterContinue: continued.tasks.length,
    android: /android/i.test(reply),
    windows: /windows/i.test(reply),
    clarification: releaseChecks ? 'publication and CI status' : 'duration',
  });
  assert.match(reply, /windows/i);
  assert.match(reply, /windows (?:release|goal)|desktop packaging|thirty minutes|30 min/i);
  assert(clarified.tasks.length > 0, 'The initial explanation must use the delegated tool');
  assert.equal(continued.tasks.length, clarified.tasks.length);
  assert(peer.audioBytes > bytes + 12000);
  assert.equal((await readPlanningState()).revision, before.revision);
} finally {
  if (peer.session.ready) await peer.end();
  await peer.disconnect();
}
