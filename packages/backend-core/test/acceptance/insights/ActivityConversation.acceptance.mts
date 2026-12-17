import { realtimeSpeech } from './RealtimeSpeech.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import knex from 'knex';
import { api, fixture, waitFor } from './DisposableInsightsOwner.mts';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import type { VoiceSessionRecovery } from '../../../../core-sdk/src/voice/VoiceModels.js';

const model = 'openai/gpt-5.4-mini';
const webrtc = process.argv.includes('--webrtc');
if (webrtc) {
  assert(process.argv.includes('--voice') && !process.argv.includes('--realtime'), 'WebRTC requires a managed Live call');
  assert(global.gc, 'Start node with --expose-gc for WebRTC shutdown');
}
const briefing = process.argv.includes('--briefing');
const lookup = process.argv.includes('--lookup');
const tools = [{ name: lookup ? 'find_work' : briefing ? 'get_briefing' : 'list_activity' }];
const prompt = lookup
  ? 'Use the find work tool to look up my atlas assignment and say the exact title back to me.'
  : briefing
    ? 'Use the get briefing tool to say my latest assignment title exactly.'
    : 'Use the list activity tool to read my latest assignment title aloud.';
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename, options: { readonly: true } },
  useNullAsDefault: true,
});
const marker = /lunar atlas/i;
const chat = (fresh: boolean) =>
  api('/conversations', { title: 'Activity review', model, fresh, assistantId: null });

async function text(fresh: boolean) {
  const { id: conversationId } = await chat(fresh);
  const { runId } = await api('/runs', {
    conversationId,
    model,
    tools,
    content: [{ type: 'text', text: prompt }],
  });
  await waitFor(async () => {
    const run = await api('/runs/' + runId);
    const status = run.status ?? run.run?.status;
    assert(
      !['cancelled', 'failed', 'waiting_for_approval'].includes(status),
      'Chat did not complete: ' + status,
    );
    return status === 'completed' ? true : undefined;
  }, 'assignment answer');
  const rows = await db('messages').where({ conversationId }).select('content', 'role');
  assert.equal(
    rows.some((r) => r.role === 'assistant' && marker.test(r.content)),
    !fresh,
    'Expected scope-specific chat response',
  );
  console.log('PASS assignment chat', { fresh });
}

async function listen(fresh: boolean, audio: Buffer, source: 'managed' | 'realtime') {
  if (!process.argv.includes('--listen')) return;
  // This is a read-only lookup. Verify the whole audible answer, not a transaction
  // timestamp. A clarification after the title may be the final utterance.
  const { observeRenderedSpeech } = await import('../voice/support/SpokenResultAudio.js');
  const { text, words, wav: speech } = await observeRenderedSpeech({
    start: 0,
    rate: 24000,
    pcm: audio.toString('base64'),
  });
  assert(text.trim(), 'Expected intelligible speech in the call');
  const spoken = words.map(({ word }) => word).join(' ');
  const title = /\bprepare the lunar atlas\b/i;
  // An independent, unprompted recognizer can resolve homophones in the title.
  // Require both to withhold the title in Fresh, even if the first heard nothing private.
  let verified = spoken;
  if (fresh || !title.test(spoken)) {
    const { default: OpenAI, toFile } = await import('openai');
    const client = new OpenAI({ maxRetries: 0, timeout: 30000 });
    const check = await client.audio.transcriptions.create({
      file: await toFile(speech, 'answer.wav'),
      model: 'gpt-transcribe',
    });
    assert(check.text.trim(), 'Expected intelligible speech on independent transcription');
    verified = check.text;
  }
  if (fresh) {
    assert(![text, spoken, verified].some((s) => marker.test(s)), 'Private assignment heard in Fresh audio');
    console.log('PASS Fresh reply heard without the private title');
  } else {
    assert.match(verified, title, 'Missing complete assignment title in received audio');
    console.log('PASS complete assignment title heard in received audio');
  }
  const output = process.env.GAIA_ACTIVITY_AUDIO_CAPTURE;
  if (output) {
    const { pcmToWav } = await import('../../../src/shared/utils/index.js');
    const wav = pcmToWav(audio, { numChannels: 1, sampleRate: 24000, bitDepth: 16 });
    const filename = fresh ? source + '-fresh.wav' : source + '.wav';
    await writeFile(join(output, filename), wav, { flag: 'wx', mode: 0o600 });
  }
}

async function realtime(fresh: boolean) {
  const { id } = await chat(fresh);
  const path = join(fixture.directory, randomUUID() + '.wav');
  try {
    await generateFixture(path, false, prompt);
    let received: Buffer | undefined;
    await realtimeSpeech(
      id,
      [wavePcm(await readFile(path))],
      tools,
      (_, bytes, _caller, reply, audio) => {
        received = audio;
        console.log('Realtime response', { fresh, bytes, hasEvidence: marker.test(reply) });
        assert.equal(marker.test(reply), !fresh);
      },
      undefined,
      'approve',
      fresh ? undefined : marker,
    );
    assert(received);
    await listen(fresh, received, 'realtime');
  } finally {
    await rm(path, { force: true });
  }
}

async function finishCall(peer: VoiceSocketPeer, path: string, failed: boolean) {
  try {
    if (peer.session.ready) await peer.end();
  } catch (error) {
    if (!failed) throw error;
    console.warn('Voice cleanup failed after the primary acceptance error.');
  } finally {
    await Promise.all([peer.disconnect(), rm(path, { force: true })]);
  }
}

async function speech(fresh: boolean) {
  const { id: conversationId } = await chat(fresh);
  const path = join(fixture.directory, randomUUID() + '.wav');
  const roomAudio: Buffer[] = [];
  const peer = new VoiceSocketPeer({
    base: new URL(fixture.GAIA_INSIGHTS_FIXTURE_API).origin,
    token: fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
    conversationId,
    modelId: process.argv.includes('--azure-live') ? 'azure:gpt-live-1.1' : acceptanceVoiceModelId,
    transport: webrtc ? 'webrtc' : 'websocket',
    onRoomAudio: (pcm) => roomAudio.push(Buffer.from(pcm)),
    tools,
    syntheticKeepalive: true,
    deadline: Date.now() + 120000,
  });
  let failed = false;
  try {
    await generateFixture(path, false, prompt);
    const pcm = wavePcm(await readFile(path));
    const started = performance.now();
    await peer.connect();
    console.log('Voice connected in', Math.round(performance.now() - started), 'ms');
    const id = peer.session.sessionIdentity?.sessionId;
    assert(id);
    const start = peer.events.length;
    const initialBytes = peer.audioBytes;
    await peer.speak(pcm);
    await peer.wait(
      () => peer.audioBytes > initialBytes,
      'spoken reply',
      45000,
    );
    await peer.waitForOutputQuiet(start);
    const read = async () => {
      try {
        return (await api('/voice/sessions/' + id)) as VoiceSessionRecovery;
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError')
          throw new Error('Timed out reading the saved voice session after 30 seconds.', { cause: error });
        throw error;
      }
    };
    if (!fresh && process.argv.includes('--overlap-voices')) {
      // Reproduce a second client opening its voice picker during an active call.
      // Keep the normal HTTP deadline. Never retry the spoken request.
      const opened = performance.now();
      const [, snapshot] = await Promise.all([api('/voices'), read()]);
      assert.equal(snapshot.session.sessionId, id);
      console.log('PASS concurrent voice discovery and session read in', Math.round(performance.now() - opened), 'ms');
    }
    const reply = (v: VoiceSessionRecovery) =>
      v.entries
        .filter((e) => e.speaker === 'assistant')
        .map((e) => e.text)
        .join(' ');
    // Wait for the delegated result, not just the initial spoken acknowledgment.
    const response = fresh
      ? await waitFor(async () => {
          const session = await read();
          const settled = session.tasks.every((task) =>
            ['completed', 'failed', 'cancelled', 'superseded'].includes(task.status),
          );
          return settled && reply(session).trim() ? session : undefined;
        }, 'final Fresh response')
      : await waitFor(async () => {
          const session = await read();
          return marker.test(reply(session)) ? session : undefined;
        }, 'spoken assignment evidence');
    await peer.waitForOutputQuiet(start);
    console.log('Managed response', {
      fresh,
      bytes: peer.audioBytes,
      hasEvidence: marker.test(reply(response)),
      tasks: response.tasks.map((task) => task.status),
    });
    assert(peer.audioBytes > 12000);
    const audio = webrtc ? roomAudio : peer.events
      .slice(start)
      .flatMap((e) => (e.type === 'voice.audio.delta' ? [Buffer.from(e.payload.audio, 'base64')] : []));
    await listen(fresh, Buffer.concat(audio), 'managed');
    const final = await read();
    assert.equal(marker.test(reply(final)), !fresh);
    if (fresh) {
      const rows = await db('messages').where({ conversationId }).select('content');
      assert(
        !rows.some((row) => marker.test(row.content)),
        'Private assignment appeared in a Fresh conversation',
      );
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await finishCall(peer, path, failed);
  }
}
try {
  const before = await api('/me/activity/summary');
  const draft = await api('/me/delegations/proposals', {
    objective: 'Prepare the lunar atlas',
    permission: 'track',
    steps: ['Review the final drawing'],
  });
  const assignment = await api('/me/delegations', {
    proposalId: draft.id,
    revision: draft.revision,
    requestId: randomUUID(),
  });
  assert.equal(assignment.status, 'waiting');
  const verify = process.argv.includes('--realtime')
    ? realtime
    : process.argv.includes('--voice')
      ? speech
      : text;
  if (process.argv.includes('--voice-first')) {
    assert(lookup && verify === realtime, 'Use --voice-first with --lookup --realtime');
    await speech(false);
  }
  await verify(false);
  await verify(true);
  assert.equal((await api('/me/activity/summary')).active, before.active + 1);
  assert.equal((await api('/me/delegations/' + draft.id)).revision, assignment.revision);
  await api('/me/delegations/' + draft.id + '/commands', {
    command: 'stop',
    revision: assignment.revision,
    requestId: randomUUID(),
  });
} finally {
  await db.destroy();
  if (webrtc) {
    const { disposeVoiceMediaRuntime } = await import('@gaia-framework/voice-media-runtime');
    await disposeVoiceMediaRuntime();
  }
}
