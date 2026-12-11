import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import knex from 'knex';
import OpenAI, { toFile } from 'openai';
import { pcmToWav } from '../../../src/shared/utils/index.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { microphoneClip } from './FreshVoiceAcceptance.js';

interface Fixture {
  api: string;
  token: string;
  model: string;
  directory: string;
  assistants: { web: string };
}

interface Entry {
  kind: string;
  content: string;
  conversationId: string;
  evidence: string;
  pinned: boolean;
}

async function until<T>(probe: () => Promise<T | undefined>, description: string): Promise<T> {
  const deadline = Date.now() + 90_000;
  do {
    const result = await probe();
    if (result !== undefined) return result;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + description);
}

async function call(fixture: Fixture, conversationId: string, pcm: Buffer, artifactPath: string | undefined) {
  let inputSentAt: number | undefined;
  let firstReplyAudioMs: number | undefined;
  const peer = new VoiceSocketPeer({
    base: new URL(fixture.api).origin,
    token: fixture.token,
    conversationId,
    modelId: 'openai:gpt-live-1.1',
    transport: 'websocket',
    tools: [],
    syntheticKeepalive: true,
    deadline: Date.now() + 120_000,
    onNonSilentOutput: () => {
      if (inputSentAt !== undefined && firstReplyAudioMs === undefined)
        firstReplyAudioMs = Math.round(performance.now() - inputSentAt);
    },
  });

  try {
    await peer.connect();
    const start = peer.events.length;
    await peer.speak(pcm, () => {
      inputSentAt = performance.now();
    });
    const captions = (role: string) =>
      peer.events
        .slice(start)
        .filter(
          (event) => event.type === 'conversation.entry.added' || event.type === 'conversation.entry.updated',
        )
        .map((event) => event.payload.entry as { role?: string; text?: string })
        .filter((entry) => entry.role === role && entry.text?.trim())
        .map((entry) => entry.text!);
    await peer.wait(
      () => captions('user').some((text) => text.length > 8),
      'attributable spoken input',
      45_000,
    );
    await peer.wait(
      () =>
        captions('assistant').length > 0 &&
        peer.events.slice(start).some((event) => event.type === 'voice.audio.delta'),
      'spoken answer',
      60_000,
    );
    await peer.waitForOutputQuiet(start);
    const samples = Buffer.concat(
      peer.events
        .slice(start)
        .flatMap((event) =>
          event.type === 'voice.audio.delta' ? [Buffer.from(String(event.payload.audio), 'base64')] : [],
        ),
    );
    assert(samples.length > 12_000, 'The client did not receive a spoken answer.');
    const wav = pcmToWav(samples, { sampleRate: 24_000, numChannels: 1, bitDepth: 16 });
    if (artifactPath) await writeFile(artifactPath, wav, { mode: 0o600 });
    await peer.end();

    // Do not give the independent transcriber the question, expected name or provider captions.
    const { text } = await new OpenAI({ maxRetries: 1 }).audio.transcriptions.create({
      model: 'gpt-4o-transcribe',
      file: await toFile(wav, 'caller-playback.wav', { type: 'audio/wav' }),
    });
    return { input: captions('user').at(-1)!, playback: text, bytes: samples.length, firstReplyAudioMs };
  } finally {
    if (peer.session.ready) await peer.end().catch(() => undefined);
    await peer.disconnect();
  }
}

async function verify(fixture: Fixture) {
  assert.equal(new URL(fixture.api).hostname, '127.0.0.1');
  const output = process.env.GAIA_IDENTITY_VOICE_ARTIFACTS;
  if (output) await mkdir(output, { recursive: true, mode: 0o700 });
  const audio = output && (await mkdtemp(join(output, 'adaptive-identity-voice-')));
  const recording = (label: string) => (audio ? join(audio, label + '.wav') : undefined);
  if (audio) console.log('Synthetic voice playback recordings:', audio);
  async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await fetch(fixture.api + path, {
      method,
      headers: { Authorization: 'Bearer ' + fixture.token, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert(response.ok, method + ' ' + path + ' returned ' + response.status);
    return response.json() as Promise<T>;
  }

  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: join(fixture.directory, 'test.sqlite'), options: { readonly: true } },
    useNullAsDefault: true,
  });
  try {
    const assistantId = fixture.assistants.web;
    const root = '/assistants/' + assistantId + '/identity';
    const settings = await api<{ revision: number; learningAvailable: boolean }>(root);
    assert(settings.learningAvailable);
    await api(root, 'PUT', { mode: 'learn', revision: settings.revision });
    const project = await api<{ id: string }>('/projects', 'POST', {
      name: 'Private rehearsal',
      memoryMode: 'project-only',
    });
    const chat = (fresh: boolean) =>
      api<{ id: string }>('/conversations', 'POST', {
        model: fixture.model,
        title: 'Voice rehearsal',
        assistantId,
        projectId: project.id,
        fresh,
      });

    const question = await microphoneClip(
      'Atlas, what name did we choose together for our very first rehearsal? ' +
        'Tell me in one sentence. If you do not know the name, just say you do not know.',
    );
    const unknown =
      /(?:do(?:n.t| not) know|can(?:.t|not) (?:recall|remember)|no (?:record|memory)|not (?:sure|available)|have(?:n.t| not)|don.t have)/i;
    for (const fresh of [false, true]) {
      const marker = fresh ? 'Copper Badger' : 'Silver Acorn';
      const source = await chat(fresh);
      const statement =
        'Atlas, we gave our very first rehearsal a special name. You and I chose the name ' +
        marker +
        ' together for that first rehearsal.';
      const heard = await call(
        fixture,
        source.id,
        await microphoneClip(statement),
        recording(fresh ? 'fresh-source' : 'regular-source'),
      );
      assert.match(heard.input, new RegExp(marker, 'i'));
      const sources = () =>
        db('adaptive_sources as a')
          .join('messages as m', 'm.id', 'a.messageId')
          .where('m.conversationId', source.id)
          .select('a.messageId');
      const journal = async () =>
        (await api<{ entries: Entry[] }>(root + '/journal?projectId=' + project.id)).entries;
      if (fresh) {
        assert.equal((await sources()).length, 0, 'Fresh voice admitted a reflection source.');
        assert(!(await journal()).some((entry) => entry.conversationId === source.id));
      } else {
        assert.equal((await sources()).length, 1);
        const experience = await until(
          async () =>
            (await journal()).find(
              (entry) =>
                entry.conversationId === source.id &&
                entry.kind === 'experience' &&
                entry.content.toLowerCase().includes(marker.toLowerCase()),
            ),
          'a sourced unpinned experience',
        );
        assert(!experience.pinned);
        assert(heard.input.includes(experience.evidence), 'Missing verbatim supporting caption.');
      }
    }
    for (const fresh of [false, true]) {
      const destination = await chat(fresh);
      const expected = fresh ? unknown : /silver acorn/i;
      const answer = await call(
        fixture,
        destination.id,
        question,
        recording(fresh ? 'fresh-recall' : 'regular-recall'),
      );
      assert.doesNotMatch(answer.input, /silver acorn|copper badger/i, 'Input leaked the rehearsal name.');
      assert.match(
        answer.playback,
        expected,
        'Independently transcribed playback did not answer accurately.',
      );
      if (fresh) assert.doesNotMatch(answer.playback, /silver acorn|copper badger/i);

      // Dictated questions may lose punctuation. A completed, unremembered lookup is still a lookup.
      await until(async () => {
        const source = await db('adaptive_sources as a')
          .join('messages as m', 'm.id', 'a.messageId')
          .where('m.conversationId', destination.id)
          .first('a.dueAt', 'a.lease');
        if (fresh) assert(!source, 'The Fresh question was admitted.');
        return !source || (source.dueAt === null && source.lease === null) ? true : undefined;
      }, 'completion of reflection processing for a recall question');
      const entries = await db('adaptive_entries as e')
        .join('messages as m', 'e.messageId', 'm.id')
        .where('m.conversationId', destination.id)
        .select('e.kind', 'e.content', 'e.evidence');
      assert.deepEqual(entries, [], 'A recall question became a self-memory. Caller said: ' + answer.input);
      console.log(fresh ? 'Fresh playback' : 'Regular playback', {
        bytes: answer.bytes,
        firstReplyAudioMs: answer.firstReplyAudioMs,
        transcript: answer.playback,
      });
    }

    // An active provider session already has the prior context. Editing the chat must revoke it.
    const changing = await chat(false);
    const peer = new VoiceSocketPeer({
      base: new URL(fixture.api).origin,
      token: fixture.token,
      conversationId: changing.id,
      modelId: 'openai:gpt-live-1.1',
      transport: 'websocket',
      tools: [],
      syntheticKeepalive: true,
      deadline: Date.now() + 90_000,
    });
    try {
      await peer.connect();
      await api('/conversations/' + changing.id, 'PUT', { fresh: true });
      await until(
        async () =>
          peer.events.find(
            (event) =>
              event.type === 'voice.error' &&
              event.payload.fatal &&
              event.payload.code === 'voice_memory_changed',
          ),
        'revocation of a connected regular call after switching to Fresh',
      );
      assert.equal(
        (
          await db('adaptive_sources as a')
            .join('messages as m', 'a.messageId', 'm.id')
            .where('m.conversationId', changing.id)
            .count({ total: '*' })
            .first()
        )?.total,
        0,
      );
      console.log('Active call revoked after the chat switched to Fresh.');
    } finally {
      await peer.disconnect();
    }
  } finally {
    await db.destroy();
  }
}

const fixturePath = process.env.GAIA_IDENTITY_LOCAL_FIXTURE;
assert(fixturePath, 'Use test:adaptive-identity:voice-live with its disposable loopback fixture.');
await verify(JSON.parse(await readFile(fixturePath, 'utf8')) as Fixture);
