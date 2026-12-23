// Run only with Insights.local.mts --activity --voice, a disposable owner and
// an explicit test-provider opt-in. No recorded human speech or external writes.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { api, fixture, waitFor } from './DisposableInsightsOwner.mts';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import type { VoiceSessionRecovery } from '../../../../core-sdk/src/voice/VoiceModels.js';

const model = 'openai/gpt-5.4-mini';
const tools = ['search_conversations', 'get_recent_conversations', 'get_conversation_history'].map(name => ({ name }));
const marker = /harbou?r lantern/i;
const prompt = 'Could you check our earlier chats and tell me the final code name we chose for the Orchid rehearsal?';

function pathId(value: unknown): string {
  assert(typeof value === 'string', 'Expected a fixture identifier');
  assert.match(value, /^[a-zA-Z0-9_-]{1,128}$/, 'Invalid fixture identifier');
  return encodeURIComponent(value);
}

async function chat(title: string, fresh = false): Promise<string> {
  const conversation = await api('/conversations', { title, model, fresh });
  return conversation.id;
}

async function text(conversationId: string, text: string) {
  const { runId } = await api('/runs', { conversationId, model, tools, content: [{ type: 'text', text }] });
  await waitFor(async () => {
    const response = await api('/runs/' + pathId(runId));
    const status = (response.run ?? response).status;
    assert(!['failed', 'cancelled', 'waiting_for_approval'].includes(status), status);
    return status === 'completed' || undefined;
  }, 'a completed answer');
  const page = await api('/conversations/' + pathId(conversationId) + '/messages/page');
  return page.messages.at(-1);
}

async function speak(fresh: boolean) {
  const conversationId = await chat('Voice handoff', fresh);
  const path = join(fixture.directory, randomUUID() + '.wav');
  const peer = new VoiceSocketPeer({
    base: new URL(fixture.GAIA_INSIGHTS_FIXTURE_API).origin,
    token: fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
    conversationId, modelId: acceptanceVoiceModelId, transport: 'websocket',
    tools, syntheticKeepalive: true, deadline: Date.now() + 150000,
  });
  try {
    await generateFixture(path, false, prompt);
    await peer.connect();
    const session = peer.session.sessionIdentity?.sessionId;
    assert(session);
    const start = peer.events.length;
    await peer.speak(wavePcm(await readFile(path)));
    await peer.wait(() => peer.audioBytes > 12000, 'audible reply', 45000);
    await peer.waitForOutputQuiet(start);
    await waitFor(async () => {
      const state: VoiceSessionRecovery = await api('/voice/sessions/' + pathId(session));
      const answer = state.entries.filter(row => row.speaker === 'assistant').map(row => row.text).join(' ');
      const settled = state.tasks.every(task => ['completed', 'cancelled', 'failed', 'superseded'].includes(task.status));
      return settled && answer.trim() && (fresh || marker.test(answer)) ? true : undefined;
    }, 'final spoken response');
    await peer.waitForOutputQuiet(start);
    const pcm = Buffer.concat(peer.events.slice(start).flatMap(event =>
      event.type === 'voice.audio.delta' ? [Buffer.from(event.payload.audio, 'base64')] : []));
    assert(pcm.length > 12000);
    const { observeRenderedSpeech } = await import('../voice/support/SpokenResultAudio.js');
    const { wav, text: firstPass } = await observeRenderedSpeech({ start: 0, rate: 24000, pcm: pcm.toString('base64') });
    const { default: OpenAI, toFile } = await import('openai');
    const transcript = await new OpenAI({ timeout: 45000, maxRetries: 0 }).audio.transcriptions.create({
      file: await toFile(wav, 'response.wav'), model: 'gpt-transcribe',
    });
    assert(transcript.text.trim());
    assert.equal(marker.test(transcript.text), !fresh, 'Received audio check failed. First pass matches: ' + marker.test(firstPass));
    if (fresh) assert.doesNotMatch(firstPass, marker);
    console.log('Verified received audio', { fresh, bytes: pcm.length });
  } finally {
    try {
      if (peer.session.ready) await peer.end();
    } finally {
      await Promise.all([peer.disconnect(), rm(path, { force: true })]);
    }
  }
}

if (!process.argv.includes('--voice-only')) {
  const origin = await chat('Orchid rehearsal decision');
  await text(origin, 'Our rehearsal was called Moon Valley. Correction, the final Orchid rehearsal name is Harbor Lantern. Just confirm it.');
  const question = await chat('New conversation');
  const answer = await text(question, prompt);
  assert.match(JSON.stringify(answer.content), marker);
  const sources: { conversationId: string; messageId: string }[] = answer.conversationSources ?? [];
  const source = sources.find(item => item.conversationId === origin);
  assert(source, 'Expected the rehearsal conversation as evidence');

  const query = new URLSearchParams({
    sourceConversationId: question,
    answerMessageId: answer.id,
    aroundMessageId: source.messageId,
  });
  const preview = await api('/conversations/' + pathId(origin) + '/messages/page?' + query);
  assert(preview.messages.some((item: { id: string }) => item.id === source.messageId));
  const isolated = await text(await chat('New conversation', true), prompt);
  assert.doesNotMatch(JSON.stringify(isolated.content), marker);
  assert(!isolated.conversationSources?.length);
  console.log('Verified text, correction, source preview and Fresh isolation');
}
if (process.argv.includes('--voice')) {
  await speak(false);
  await speak(true);
}
