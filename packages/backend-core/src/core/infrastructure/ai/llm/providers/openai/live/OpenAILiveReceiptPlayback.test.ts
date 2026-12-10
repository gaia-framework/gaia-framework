import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import OpenAI from 'openai';
import { matchesReceiptSpeech } from './OpenAILiveReceiptVerification.js';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { OpenAILiveReceiptPlayback, ReceiptAudioError, parseCommittedReceipt, renderOpenAIReceipt, trimReceiptLeadIn } from './OpenAILiveReceiptPlayback.js';

const frame = (value: number) => new Uint8Array(960).fill(value);
const receipt = (revision: number, confirmation: string, resourceId = 'cart') => ({ resourceId, revision, confirmation });

function fixture() {
  const events: VoiceProviderEvent[] = [];
  const requests: Array<{ text: string; signal: AbortSignal; resolve: (pcm: Uint8Array) => void; reject: () => void }> = [];
  const playback = new OpenAILiveReceiptPlayback((text, signal) => new Promise((resolve, reject) => {
    requests.push({ text, signal, resolve, reject: () => reject(new Error('speech unavailable')) });
  }), event => events.push(event));

  return { events, requests, playback };
}

describe('Fixed-text Live receipt playback', () => {
  it('retains the onset, internal pauses and whole ending before verifying the shortened clip', () => {
    const word = Buffer.from([33, 0, 10, 0]);
    const spoken = Buffer.concat([word, Buffer.alloc(12000), word, Buffer.alloc(960)]);
    const prefix = Buffer.alloc(24000);
    assert.deepEqual(trimReceiptLeadIn(Buffer.concat([prefix, spoken])), Buffer.concat([prefix.subarray(-4800), spoken]));
    assert.deepEqual(trimReceiptLeadIn(spoken), spoken);
    assert.deepEqual(trimReceiptLeadIn(prefix), prefix);
  });

  it('rejects a changed quantity, a dropped modifier, a change of sign or units, and a second readback', () => {
    assert(matchesReceiptSpeech('6 tacos, 1 without cheese.', 'Six tacos. One without cheese.'));
    for (const mistaken of ['Two tacos, one without cheese.', 'Six tacos, one without.', 'Six tacos. Six tacos, one without cheese.'])
      assert.equal(matchesReceiptSpeech('6 tacos, 1 without cheese.', mistaken), false);
    assert.equal(matchesReceiptSpeech('-3.5 °C', '3.5 °C'), false);
    assert.equal(matchesReceiptSpeech('3.5 kg', '35 kg'), false);
    assert.equal(matchesReceiptSpeech('.5 mg', '5 mg'), false);
    assert.equal(matchesReceiptSpeech('one2', '12'), false);
    assert.equal(matchesReceiptSpeech('3.5 kg', '3.5 lb'), false);
    assert.equal(matchesReceiptSpeech('3 mW', '3 MW'), false);
    assert.equal(matchesReceiptSpeech('5 Ms', '5 ms'), false);
    assert.equal(matchesReceiptSpeech('5 Mm', '5 mm'), false);
    assert.equal(matchesReceiptSpeech('Account Ab', 'Account ab'), false);
    assert(matchesReceiptSpeech('5 Ms', 'Five Ms.'));
    assert.equal(matchesReceiptSpeech('10²', '102'), false);
  });

  it('discards mismatched synthesized samples and returns only a verified attempt', async () => {
    let attempts = 0;
    let canVerify = true;
    const client = new OpenAI({ apiKey: 'fixture', fetch: async (request, init) => {
      assert(String(request).endsWith('/audio/transcriptions'));
      const data = await new Response(init?.body).formData();
      assert.equal(data.get('model'), 'gpt-transcribe');
      assert.equal(data.has('prompt'), false);
      assert.equal(data.has('keywords'), false);

      return Response.json({ text: canVerify && attempts === 2 ? 'Six tacos.' : 'Two tacos.' });
    }});
    const render = renderOpenAIReceipt(client, 'halo', (_client, voice) => {
      assert.equal(voice, 'halo');
      return Promise.resolve(Buffer.from(frame(++attempts)));
    });
    assert.deepEqual(Array.from(await render('6 tacos.', new AbortController().signal)), Array.from(frame(2)));
    assert.equal(attempts, 2);
    const reused = await render('6 tacos.', new AbortController().signal);
    reused.fill(99);
    assert.deepEqual(Array.from(await render('6 tacos.', new AbortController().signal)), Array.from(frame(2)));
    assert.equal(attempts, 2);
    await assert.rejects(render('6 tacos.', AbortSignal.abort()));

    canVerify = false;
    await assert.rejects(render('5 tacos.', new AbortController().signal), /verify spoken receipt/);
    assert.equal(attempts, 4);
  });

  it('plays only the first independently verified copy of a repeated receipt', async () => {
    const spoken = Buffer.alloc(4_800, 1);
    const repeated = Buffer.concat([spoken, Buffer.alloc(36_000), spoken]);
    let syntheses = 0;
    const checked: number[] = [];
    const client = new OpenAI({ apiKey: 'fixture', fetch: async (_request, init) => {
      const data = await new Response(init?.body).formData();
      checked.push((data.get('file') as Blob).size - 44);

      return Response.json({ text: 'Five tacos.' });
    }});
    const render = renderOpenAIReceipt(client, 'marin', () => {
      syntheses++;
      return Promise.resolve(repeated);
    });
    const played = await render('5 tacos.', new AbortController().signal);
    assert.equal(syntheses, 1);
    assert.equal(checked.length, 2);
    assert.equal(checked[0] + checked[1], repeated.length);
    assert(checked[0] >= spoken.length && checked[0] < repeated.length - spoken.length);
    assert.deepEqual(played, repeated.subarray(0, checked[0]));
    assert.deepEqual(await render('5 tacos.', new AbortController().signal), played);
    assert.equal(checked.length, 2);
  });

  it('retries when the first verified part still contains separate utterances', async () => {
    const spoken = Buffer.alloc(4_800, 1);
    const ambiguous = Buffer.concat([spoken, Buffer.alloc(36_000), spoken, Buffer.alloc(48_000), spoken]);
    let syntheses = 0;
    const client = new OpenAI({
      apiKey: 'fixture',
      fetch: () => Promise.resolve(Response.json({ text: 'Five tacos.' }))
    });
    const render = renderOpenAIReceipt(client, 'marin', () => {
      syntheses++;
      return Promise.resolve(syntheses === 1 ? ambiguous : spoken);
    });
    assert.deepEqual(await render('5 tacos.', new AbortController().signal), spoken);
    assert.equal(syntheses, 2);
  });

  it('verifies and plays only the spoken prefix before isolated low-level tail noise', async () => {
    const voiced = Buffer.alloc(4_800, 48);
    const tail = Buffer.alloc(960);
    tail.writeInt16LE(53);
    const source = Buffer.concat([voiced, Buffer.alloc(38_400), tail]);
    const uploads: Buffer[] = [];
    const client = new OpenAI({ apiKey: 'fixture', fetch: async (_request, init) => {
      const data = await new Response(init?.body).formData();
      const pcm = Buffer.from(await (data.get('file') as Blob).arrayBuffer()).subarray(44);
      uploads.push(pcm);

      return Response.json({ text: 'Five tacos.' });
    }});
    const render = renderOpenAIReceipt(client, 'marin', () => Promise.resolve(source));
    const heard = await render('5 tacos.', new AbortController().signal);
    assert.equal(uploads.length, 1);
    assert(heard.length >= voiced.length + 300 * 48 && heard.length < source.length);
    assert.deepEqual(heard, uploads[0]);
    assert.deepEqual(heard, source.subarray(0, heard.length));
    await assert.rejects(render('5 tacos, 1 without cheese.', new AbortController().signal), /verify spoken receipt/);
    assert.equal(uploads.length, 3);
  });

  it('verifies both parts of a quiet recording when their levels are comparable', async () => {
    const voice = Buffer.alloc(4_800);
    for (let i = 0; i < voice.length; i += 2) voice.writeInt16LE(50, i);
    const source = Buffer.concat([voice, Buffer.alloc(36_000), voice]);
    let checks = 0;
    const client = new OpenAI({ apiKey: 'fixture', fetch: async (_request, init) => {
      const data = await new Response(init?.body).formData();
      const wav = Buffer.from(await (data.get('file') as Blob).arrayBuffer());
      checks++;

      return Response.json({ text: wav.readInt16LE(44) === 50 ? 'Five tacos.' : 'One without cheese.' });
    }});
    const render = renderOpenAIReceipt(client, 'marin', () => Promise.resolve(source));
    assert.deepEqual(await render('5 tacos, 1 without cheese.', new AbortController().signal), source);
    assert.equal(checks, 2);
  });

  it('rejects conflicting parts even when one contains the complete requested receipt', async () => {
    const wrong = Buffer.alloc(4_800, 2);
    const mixed = Buffer.concat([Buffer.alloc(4_800, 1), Buffer.alloc(36_000), wrong]);
    let syntheses = 0;
    const client = new OpenAI({ apiKey: 'fixture', fetch: async (_request, init) => {
      const data = await new Response(init?.body).formData();
      const wav = Buffer.from(await (data.get('file') as Blob).arrayBuffer());

      return Response.json({ text: wav[44] === 1 ? 'Five tacos.' : 'Two tacos.' });
    }});
    const render = renderOpenAIReceipt(client, 'marin', () => {
      syntheses++;
      return Promise.resolve(mixed);
    });
    await assert.rejects(render('5 tacos.', new AbortController().signal), /verify spoken receipt/);
    assert.equal(syntheses, 2);
  });

  it('keeps a legitimate modifier after an internal pause in the verified audio', async () => {
    const quantity = Buffer.alloc(4_800, 1);
    const modifier = Buffer.alloc(4_800, 2);
    const spoken = Buffer.concat([quantity, Buffer.alloc(36_000), modifier]);
    const client = new OpenAI({ apiKey: 'fixture', fetch: async (_request, init) => {
      const data = await new Response(init?.body).formData();
      const wav = Buffer.from(await (data.get('file') as Blob).arrayBuffer());

      return Response.json({ text: wav[44] === 1 ? 'Five tacos.' : 'One without cheese.' });
    }});
    const render = renderOpenAIReceipt(client, 'marin', () => Promise.resolve(spoken));
    assert.deepEqual(await render('5 tacos, 1 without cheese.', new AbortController().signal), spoken);
  });

  it('retries a transient verification error on the same audio and rejects permanent errors', async () => {
    let syntheses = 0;
    let verifications = 0;
    let permanentFailure = false;
    const client = new OpenAI({ apiKey: 'fixture', fetch: async () => {
      verifications++;
      if (permanentFailure) return Response.json({}, { status: 401 });

      return verifications === 1 ? Response.json({}, { status: 503 }) : Response.json({ text: 'Six tacos.' });
    }});
    const render = renderOpenAIReceipt(client, 'marin', () => Promise.resolve(Buffer.from(frame(++syntheses))));
    const owner = new AbortController();
    assert.deepEqual(await render('6 tacos.', owner.signal), Buffer.from(frame(1)));
    assert.equal(syntheses, 1);
    assert.equal(verifications, 2);

    permanentFailure = true;
    await assert.rejects(render('5 tacos.', owner.signal), { diagnostic: { stage: 'receipt_transcription', httpStatus: 401 } });
    assert.equal(verifications, 3);
  });

  it('preserves the spoken text and validates the resource revision at the worker boundary', () => {
    assert.deepEqual(parseCommittedReceipt(JSON.stringify(receipt(2, 'Six tacos.'))), receipt(2, 'Six tacos.'));
    assert.throws(() => parseCommittedReceipt('{"confirmation":"Six tacos."}'));
  });

  it('renders a prepared reply once without creating a resource revision', async () => {
    const { playback, requests, events } = fixture();
    const notifications: string[] = [];
    const notify = (text: string) => { notifications.push(text); };
    playback.playReply('reply:1', 'Azalea.', notify);
    playback.playReply('reply:1', 'Changed.', notify);
    assert.deepEqual(notifications, ['Azalea.']);
    assert.equal(requests[0].text, 'Azalea.');
    requests[0].resolve(frame(6));
    await setImmediate();
    assert.deepEqual(events.flatMap(e => e.type === 'transcript' ? [e.text] : []), ['Azalea.']);
    assert(events.some(e => e.type === 'ack' && e.commandType === 'reply.audio.submitted'));
    playback.playReply('reply:2', 'Tulip.', notify, 'active_call');
    assert.equal(requests.length, 1);
    assert.deepEqual(notifications, ['Azalea.', 'Tulip.']);
    assert.throws(() => playback.playReply('reply:3', ' ', notify));
  });

  it('returns ordinary reply playback to the original call if verification fails', async () => {
    const events: VoiceProviderEvent[] = [];
    const playback = new OpenAILiveReceiptPlayback(async () => { throw new ReceiptAudioError('receipt_mismatch'); },
      event => events.push(event));
    let calls = 0;
    playback.playReply('answer', 'Azalea.', () => {}, 'verified', () => { calls++; });
    await setImmediate();
    playback.observe({ type: 'audio', pcm: frame(2) });
    assert.equal(calls, 1);
    assert.deepEqual(events.map(e => e.type), ['audio']);
  });

  it('publishes only receipt samples and their matching transcript, then waits for a new user turn', async () => {
    const { playback, requests, events } = fixture();
    playback.play('r', receipt(2, 'Six tacos.'));
    playback.observe({ type: 'audio', pcm: frame(2) });
    playback.observe({ type: 'transcript', speaker: 'assistant', text: 'Two tacos.', id: 'model', startMs: 0, endMs: 10 });
    requests[0].resolve(frame(6));
    await setImmediate();
    assert.deepEqual(events.map(e => e.type), ['audio', 'archive_audio', 'transcript', 'ack']);
    assert.deepEqual(events[0], { type: 'audio', pcm: frame(6) });
    assert.equal(events[2].type === 'transcript' && events[2].text, 'Six tacos.');
    playback.observe({ type: 'audio', pcm: frame(2) });
    assert.equal(events.length, 4);
    playback.observe({ type: 'transcript', speaker: 'user', text: 'Check out.', id: 'next', startMs: 50, endMs: 200 });
    playback.observe({ type: 'archive_audio', pcm: frame(2), startMs: 1, endMs: 10 });
    playback.observe({ type: 'audio', pcm: frame(9) });
    assert.deepEqual(events.map(e => e.type).slice(4), ['transcript', 'audio']);
  });

  it('retires stale revisions and duplicate commands while preserving independent receipts in order', async () => {
    const { playback, requests, events } = fixture();
    playback.play('old', receipt(1, 'Two tacos.'));
    playback.play('ticket', receipt(1, 'Ticket saved.', 'ticket'));
    playback.play('fixed', receipt(2, 'Six tacos.'));
    playback.play('late', receipt(1, 'Two tacos.'));
    playback.play('fixed', receipt(2, 'Six tacos.'));
    assert(requests[0].signal.aborted);
    assert.equal(requests[1].text, 'Ticket saved.');
    requests[0].resolve(frame(2));
    requests[1].resolve(frame(3));
    await setImmediate();
    assert.equal(requests[2].text, 'Six tacos.');
    requests[2].resolve(frame(6));
    await setImmediate();
    assert.deepEqual(events.flatMap(e => e.type === 'transcript' ? [e.text] : []), ['Ticket saved.', 'Six tacos.']);
  });

  it('finishes the saved receipt when a late user caption describes earlier speech', async () => {
    const { playback, requests, events } = fixture();
    playback.observe({ type: 'transcript', speaker: 'user', id: 'lead', text: 'Two', startMs: 0, endMs: 10 });
    playback.observe({ type: 'archive_audio', pcm: frame(2), startMs: 20, endMs: 40 });
    playback.play('saved', receipt(1, 'Two tacos.'));
    playback.observe({ type: 'transcript', speaker: 'user', id: 'tail', text: ' tacos', startMs: 10, endMs: 40 });

    assert.equal(requests[0].signal.aborted, false);
    requests[0].resolve(frame(6));
    await setImmediate();

    assert(events.some(event => event.type === 'transcript' && event.id === 'tail'));
    assert(events.some(event => event.type === 'ack' && event.commandId === 'saved'));
  });

  it('cancels remaining audio on interruption and preserves final usage during teardown', async () => {
    const { playback, requests, events } = fixture();
    playback.play('r', receipt(1, 'Original.'));
    requests[0].resolve(new Uint8Array(960 * 5));
    await setImmediate();
    assert(events.some(e => e.type === 'audio'));
    playback.observe({ type: 'transcript', speaker: 'user', text: 'Actually', id: 'new', startMs: 100, endMs: 150 });
    assert(requests[0].signal.aborted);
    playback.close();
    playback.observe({ type: 'usage', final: true, seconds: 1 });
    playback.observe({ type: 'closed' });
    assert(!events.some(e => e.type === 'ack' || e.type === 'transcript' && e.speaker === 'assistant'));
    assert.deepEqual(events.slice(-2).map(e => e.type), ['usage', 'closed']);
  });

  it('reports a synthesis failure without playing model guesses or acknowledging a spoken receipt', async () => {
    const { playback, requests, events } = fixture();
    playback.play('r', receipt(2, 'Six tacos.'));
    requests[0].reject();
    await setImmediate();
    playback.observe({ type: 'audio', pcm: frame(2) });
    assert.deepEqual(events.map(e => e.type), ['error']);
    playback.resume();
    playback.observe({ type: 'audio', pcm: frame(3) });
    assert.equal(events.at(-1)?.type, 'audio');
  });
});
