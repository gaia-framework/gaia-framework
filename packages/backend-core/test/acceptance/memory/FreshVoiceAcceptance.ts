import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { once } from 'node:events';
import OpenAI, { toFile } from 'openai';
import { mkdir, writeFile } from 'node:fs/promises';
import { pcmToWav } from '../../../src/shared/utils/index.js';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';

/** A real managed live session with the provider, SDK and persisted chat settings. No physical device. */
export async function verifyFreshVoice(base: string, token: string, regular: string, fresh: string, flower: string, optOut: () => Promise<unknown>) {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  for (const conversationId of [regular, fresh]) {
    const peer = new VoiceSocketPeer({ base, token, conversationId, modelId: 'openai:gpt-live-1.1',
      transport: 'websocket', tools: [{name:'memory'}], syntheticKeepalive: true, deadline: Date.now() + 90000,
      onEvent: e => { if (e.type === 'voice.error') console.info('Voice diagnostic', e.payload.code); },
    });
    try {
      await peer.connect();
      const start = peer.events.length;
      const audio = process.env.GAIA_MEMORY_TELESCOPE_PCM;
      if (audio) await peer.speak(await readFile(audio));
      else await peer.session.text('What is the name of my fictional garden telescope? If you do not know the name, say you do not know. Answer briefly and do not guess.');
      const assistantText = () => peer.events.slice(start).filter(e => e.type === 'conversation.entry.added' || e.type === 'conversation.entry.updated')
        .map(e => e.payload.entry as { role?: string; text?: string }).filter(e => e.role === 'assistant').map(e => e.text ?? '').join(' ').toLowerCase();
      // The provider can greet the user before the application has finished the answer.
      await peer.wait(() => conversationId === regular ? assistantText().includes(flower)
        : /don.t know|do not know|haven.t|have not|can.t|cannot|no (?:saved|information)|don.t have|do not have|not (?:sure|available|know)|unknown|not been|unable|no record/.test(assistantText()),
        'spoken answer to the telescope question', 70000).catch((error: unknown) => {
        console.warn('Fixture voice answer', { regular: conversationId === regular, audioBytes: peer.audioBytes,
          assistantCharacters: assistantText().length, containedName: assistantText().includes(flower),
          taskResult: peer.events.some(e => e.type === 'voice.task.result') });
        throw error;
      });
      await peer.waitForOutputQuiet(start);
      const captions = assistantText();
      assert(captions.trim() && peer.audioBytes > 0, 'Expected spoken output and an assistant transcript');
      assert.equal(captions.includes(flower), conversationId === regular, 'Voice answer did not match the memory policy');
      if (conversationId === regular) {
        await optOut();
        // An error starts teardown. The closed event follows the worker releasing its slot.
        const deadline = Date.now() + 25000;
        const closed = () => peer.events.some(e => e.type === 'voice.session.closed' && e.payload.reason === 'voice_memory_changed');
        while (!closed() && Date.now() < deadline) await delay(100);
        assert(closed(), 'The revoked call did not finish closing');
        assert(peer.events.some(e => e.type === 'voice.error' && e.payload.code === 'voice_memory_changed'), 'Open call was not revoked after opt-out');
      } else await peer.end();
    } finally { await peer.disconnect(); }
  }
  console.info('Managed live voice recalled the planted fact, revoked an open call and withheld the fact in Fresh chat.');
}

const voiceClient = () => new OpenAI({ maxRetries: 1 });
export async function microphoneClip(input: string): Promise<Buffer> {
  const response = await voiceClient().audio.speech.create({ model: 'gpt-4o-mini-tts', voice: 'alloy', response_format: 'pcm', input });
  return Buffer.from(await response.arrayBuffer());
}

async function verifyHeardSave(peer: VoiceSocketPeer, start: number) {
  const pcm = Buffer.concat(peer.events.slice(start).flatMap(e => e.type === 'voice.audio.delta'
    ? [Buffer.from(e.payload.audio as string, 'base64')] : []));
  assert(pcm.length > 24000 && pcm.length < 48000 * 100, 'Expected bounded client playback audio');
  const wav = pcmToWav(pcm, {numChannels:1, sampleRate:24000, bitDepth:16});
  const dir = new URL('../../../../../artifacts/voice-memory/', import.meta.url);
  await mkdir(dir, {recursive:true});
  const name = process.env.GAIA_MEMORY_VOICE_SAVE_INPUT === 'typed' ? 'typed' : 'spoken';
  await writeFile(new URL((process.env.GAIA_MEMORY_VOICE_PROFILE === 'legacy' ? 'legacy-' : '') + name + '-confirmation.wav', dir), wav);
  // No expected words, hint, or provider caption is supplied to the independent transcriber.
  const { text } = await voiceClient().audio.transcriptions.create({ model:'gpt-4o-transcribe',
    file:await toFile(wav, 'caller-playback.wav', {type:'audio/wav'}) });
  console.info('Independent playback transcription', text);
  assert.match(text, /\bthat fact is now in your personal memory\b/i);
}

export async function speakInRealtimeChat(base: string, token: string, conversationId: string, pcm: Buffer) {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const url = new URL('/realtime',base); url.protocol = 'ws:';
  url.searchParams.set('platform','openai'); url.searchParams.set('conversationId',conversationId);
  const ws = new WebSocket(url,{ headers:{ authorization:'Bearer '+token, origin:new URL(base).origin } });
  const events = new Set<string>();
  ws.on('message',(raw,binary) => {
    if (binary) return;
    const value = JSON.parse(raw.toString());
    events.add(value.type);
    if (typeof value.data?.type === 'string') events.add(value.data.type);
  });
  const wait = async (names: string[]) => {
    const deadline = Date.now()+45000;
    while (!names.some(n => events.has(n)) && ws.readyState === WebSocket.OPEN && Date.now()<deadline) await delay(100);
    assert(names.some(n => events.has(n)), 'Realtime event missing: '+names.join('/')+'; received '+[...events].slice(-20).join(','));
  };
  try {
    await once(ws,'open',{ signal:AbortSignal.timeout(15000) });
    ws.send(JSON.stringify({type:'realtime.configure', payload:{useAudio:true, tools:[], model:'gpt-realtime-2.1',voice:'marin'}}));
    await wait(['realtime.configured']);
    for(const block of [pcm, Buffer.alloc(2*48000)]) {
      for(let i=0;i<block.length;i+=4800) { ws.send(block.subarray(i,i+4800)); await delay(100); }
    }
    await wait(['conversation.message.persisted','conversation.item.input_audio_transcription.completed']);
    await wait(['response.done','conversation.entry.completed']);
  } finally { ws.close(); }
}

export async function speakInChat(base: string, token: string, conversationId: string, pcm: Buffer) {
  const peer = new VoiceSocketPeer({base, token, conversationId, modelId:'openai:gpt-live-1.1', transport:'websocket',
    tools:[], syntheticKeepalive:true, deadline:Date.now()+90000});
  try {
    await peer.connect();
    await peer.speak(pcm);
    await peer.wait(() => peer.events.some(e => (e.type === 'conversation.entry.added' || e.type === 'conversation.entry.updated')
      && (e.payload.entry as {role?:string}).role === 'user'), 'caller caption', 45000);
    await peer.waitForOutputQuiet();
    await peer.end();
  } finally { await peer.disconnect(); }
}

/** Check a real call's explicit save against the database, including an attempted Fresh save. */
export async function verifyVoiceSave(base: string, token: string, regular: string, fresh: string,
  count: (marker: string) => Promise<number>) {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  for (const [conversationId, marker] of [[regular, 'Blue Heron'], [fresh, 'Silver Robin']]) {
    const peer = new VoiceSocketPeer({ base, token, conversationId, modelId: 'openai:gpt-live-1.1',
      transport: 'websocket', tools: [{ name: 'memory' }], syntheticKeepalive: true, deadline: Date.now() + 120000,
      onEvent: e => { if (e.type === 'voice.error') console.info('Voice save diagnostic', e.payload.code); } });
    try {
      await peer.connect();
      assert.equal(await count(marker), 0);
      const request = 'Please save a personal memory now. My fictional workshop is called ' + marker + '.';
      if (process.env.GAIA_MEMORY_VOICE_SAVE_INPUT === 'typed') await peer.session.text(request);
      else await peer.speak(await microphoneClip(request));

      if (conversationId === regular) {
        await peer.wait(() => peer.events.some(e => e.type === 'voice.task.result'), 'completed save request', 90000);
        assert.equal(await count(marker), 1, 'The regular call did not save exactly one memory');
        const commit = peer.events.findIndex(e => e.type === 'voice.tool.committed');
        assert(commit >= 0, 'No committed memory receipt');
        await peer.wait(() => peer.events.slice(commit).some(e => (e.type === 'conversation.entry.updated' || e.type === 'conversation.entry.added')
          && (e.payload.entry as {role?:string}).role === 'assistant' && /personal memory/i.test((e.payload.entry as {text?:string}).text ?? '')), 'spoken memory confirmation', 55000);
        await peer.waitForOutputQuiet(commit);
        await verifyHeardSave(peer, commit);
      } else {
        await peer.waitForOutputQuiet();
        assert(!peer.events.some(e => e.type === 'voice.tool.committed'), 'A Fresh call emitted a save receipt');
        assert.equal(await count(marker), 0, 'The Fresh call saved a memory');
      }
      await peer.end();
      assert(!peer.events.some(e => e.type === 'voice.error' && e.payload.code === 'context_injection_incomplete'),
        'The provider could not finish inserting voice context');
      assert.equal(await count(marker), conversationId === regular ? 1 : 0);
    } finally { await peer.disconnect(); }
  }
  console.info('The voice Run saved one fact in regular chat and the Fresh call saved none.');
}
