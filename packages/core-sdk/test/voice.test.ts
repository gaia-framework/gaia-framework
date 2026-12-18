import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceSessionsClient } from '../src/clients/VoiceSessionsClient';
import { LiveVoiceSession } from '../src/voice/LiveVoiceSession';
import { decodeVoiceAudioFrame } from '../src/voice/VoiceAudioFrame';

test('Live configure carries explicit child review support without enabling legacy clients', () => {
  const sent: string[] = [];
  const transport = { send: (value: string | Uint8Array) => sent.push(String(value)), close() {}, bufferedAmount: 0 };
  const legacy = new LiveVoiceSession(transport, () => {});
  legacy.configure({ conversationId: 'conversation', modelId: 'live' });
  assert.equal(JSON.parse(sent[0]).payload.clientCapabilities, undefined);
  const capable = new LiveVoiceSession(transport, () => {});
  capable.configure({ conversationId: 'conversation', modelId: 'live',
    clientCapabilities: { transports: ['websocket'], subagents: true } });
  assert.deepEqual(JSON.parse(sent[1]).payload.clientCapabilities, { transports: ['websocket'], subagents: true });
});

const ready = {
  version: 1,
  type: 'voice.session.ready',
  sessionId: 'session',
  epoch: 2,
  generation: 3,
  sequence: 1,
  conversationId: 'conversation',
  payload: {
    voice: 'marin',
    model: {
      id: 'openai:gpt-live-1.1',
      runtime: 'live',
      protocolVersion: 1,
      websocketRoute: '/live',
      audio: { encoding: 'pcm16le', sampleRate: 24_000, channels: 1 },
      voices: [{ id: 'marin' }],
    }
  }
};

test('H.264 depends on the connected capability and drops congestion before audio', () => {
  const sent: Array<string | Uint8Array> = [];
  const transport = { send: (value: string | Uint8Array) => sent.push(value), close() {}, bufferedAmount: 0 };
  const frame = { h264: 'AAAAAWcA', sequence: 0, timestampMs: 5 };

  for (const fps of [undefined, 0, 61, 30, 60]) {
    const session = new LiveVoiceSession(transport, () => {});
    const model = { ...ready.payload.model, id: 'openai:gpt-live-1.2', provider: 'openai', capabilities: { continuousVideo: true, videoStreamFps: fps } };
    session.configure({ conversationId: ready.conversationId, modelId: model.id });
    session.accept(JSON.stringify({ ...ready, payload: { ...ready.payload, model } }));
    assert.equal(session.videoFrame(frame), fps === 30 || fps === 60);
    assert.equal(session.video('/9j/2Q=='), false);

    if (fps !== 30 && fps !== 60) continue;
    assert.deepEqual(JSON.parse(String(sent.at(-1))).payload, frame);
    assert.throws(() => session.videoFrame({ ...frame, h264: '/9j/AAAA' }));
    assert.throws(() => session.videoFrame({ ...frame, sequence: -1 }));
    transport.bufferedAmount = 5000;
    assert.equal(session.videoFrame(frame), false);
    transport.bufferedAmount = 0;
    session.transportClosed();
    assert.equal(session.videoFrame(frame), false);
  }
});

test('camera frames require advertised support and never displace microphone controls', () => {
  const sent: Array<string | Uint8Array> = [];
  const transport = { send: (value: string | Uint8Array) => sent.push(value), close() {}, bufferedAmount: 0 };
  const frame = Buffer.from([255, 216, 255, 0, 255, 217]).toString('base64');
  const create = (modelId = ready.payload.model.id) => {
    const session = new LiveVoiceSession(transport, () => {});
    session.configure({ conversationId: ready.conversationId, modelId });
    return session;
  };
  const previous = create();
  previous.accept(JSON.stringify(ready));
  assert.equal(previous.video(frame), false);

  const model = { ...ready.payload.model, id: 'google:gemini-live-1', provider: 'google', capabilities: { continuousVideo: true } };
  const session = create(model.id);
  assert.equal(session.video(frame), false);
  session.accept(JSON.stringify({ ...ready, payload: { ...ready.payload, model } }));
  assert.throws(() => session.video('data:image/jpeg;base64,' + frame));
  assert.throws(() => session.video('/9j/' + 'A'.repeat(174760)));
  transport.bufferedAmount = 5000;
  assert.equal(session.video(frame), false);
  transport.bufferedAmount = 0;
  assert.equal(session.video(frame), true);
  assert.equal(session.video(frame), false);
  const video = JSON.parse(String(sent.at(-1)));
  assert.equal(video.type, 'voice.input.video');
  assert.deepEqual(video.payload, { jpeg: frame });
  session.audio(new Uint8Array(960), 0);
  assert.ok(sent.at(-1) instanceof Uint8Array);
  session.transportClosed();
  assert.equal(session.video(frame), false);
});

test('recovery exposes the stored delegation mode and accepts older sessions without one', async () => {
  for (const mode of ['client', 'responses', undefined] as const) {
    const client = new VoiceSessionsClient({
      request: async () => Response.json({ session: { delegationMode: mode } })
    });
    const recovered = await client.getSession('call');
    assert.equal(recovered.session.delegationMode, mode);
  }
});

test('request answers preserve revision, question identity, command id and authenticated encoded paths', async () => {
  const input = {
    expectedRevision: 3,
    commandId: 'command',
    questionId: 'question',
    text: 'Michigan'
  };
  const current = {
    id: 'request',
    revision: 4,
    state: 'awaiting_clarification',
    summary: 'Weather'
  };
  const client = new VoiceSessionsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/voice/sessions/session%2Fid/requests/request%3Fid/clarifications');
      assert.equal(token, 'owner');
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), input);

      return Response.json({ status: 'accepted', request: current });
    }
  });

  assert.deepEqual(await client.answerRequest('session/id', 'request?id', input, { token: 'owner' }), { status: 'accepted', request: current });

  const stale = new VoiceSessionsClient({
    request: async () => Response.json({
      error: 'Request changed',
      code: 'voice_request_stale',
      details: { current }
    }, { status: 409 })
  });

  await assert.rejects(stale.cancelRequest('session', 'request', { commandId: 'cancel', expectedRevision: 3 }),
    error => error instanceof Error && (error as { status?: number }).status === 409
      && (error as { code?: string }).code === 'voice_request_stale');
});

test('image-only call input retains empty text and waits for its scoped acknowledgment', async () => {
  const sent: string[] = [];
  const session = new LiveVoiceSession({
    send(data) {
      if (typeof data === 'string')
        sent.push(data);
    },
    bufferedAmount: 0,
    close() {}
  }, () => {});
  session.configure({ conversationId: 'conversation', modelId: 'openai:gpt-live-1.1' });
  session.accept(JSON.stringify(ready));
  const accepted = session.text('', ['image']);
  const command = JSON.parse(sent.at(-1)!);

  assert.deepEqual(command.payload, { text: '', imageMediaIds: ['image'] });

  session.accept(JSON.stringify({
    ...ready,
    type: 'voice.command.accepted',
    sequence: 2,
    commandId: command.id,
    payload: {}
  }));

  await accepted;

  await assert.rejects(session.text(' ', []));

  session.transportClosed();
});

test('caption replay preserves server scope, ownership path encoding, cancellation and authorization errors', async () => {
  const controller = new AbortController();
  const client = new VoiceSessionsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/voice/sessions/call%2Fid/entries/entry%3Fid/replay');
      assert.equal(init.signal, controller.signal);
      assert.equal(token, 'token');

      return Response.json({
        sessionId: 'call/id',
        entryId: 'entry?id',
        scope: 'session',
        reason: 'message_timing_unavailable',
        recordings: []
      });
    }
  });
  const replay = await client.getEntryReplay('call/id', 'entry?id', { token: 'token', signal: controller.signal });

  assert.equal(replay.scope, 'session');
  assert.equal(replay.reason, 'message_timing_unavailable');
  await assert.rejects(new VoiceSessionsClient({ request: async () => new Response('', { status: 403 }) }).getEntryReplay('call', 'entry'));
});

test('call listing encodes conversation/cursor and preserves authentication failure rather than treating it as old-server fallback', async () => {
  const controller = new AbortController();
  const client = new VoiceSessionsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/voice/sessions?conversationId=chat%26other&before=cursor%3F');
      assert.equal(token, 'test-token');
      assert.equal(init.signal, controller.signal);

      return Response.json({ sessions: [], nextCursor: 'older' });
    }
  });

  assert.equal(
    (await client.listSessions('chat&other', 'cursor?', { token: 'test-token', signal: controller.signal })).nextCursor,
    'older'
  );

  for (const status of [404, 405])
    assert.deepEqual(await new VoiceSessionsClient({ request: async () => new Response('', { status }) }).listSessions('chat'), { sessions: [] });

  await assert.rejects(new VoiceSessionsClient({ request: async () => new Response('', { status: 401 }) }).listSessions('chat'));
});

test('message export uses authorized GAIA media delivery, never the provider URL or a whole-call recording', async () => {
  const controller = new AbortController();
  const paths: string[] = [];
  const chunks: number[] = [];
  const client = new VoiceSessionsClient({
    request: async (path, init, token) => {
      paths.push(path);

      assert.equal(token, 'owner-token');
      assert.equal(init.signal, controller.signal);

      if (paths.length === 1)
        return Response.json({
          sessionId: 'call',
          entryId: 'entry',
          scope: 'message',
          status: 'available',
          mediaId: 'clip/id',
          url: 'https://untrusted.example/audio.wav'
        });

      return new Response(Uint8Array.of(1, 2, 3));
    }
  });

  await client.exportEntryRecording('call', 'entry', new WritableStream({
    write(chunk) {
      chunks.push(...chunk);
    }
  }),
    { token: 'owner-token', signal: controller.signal });

  assert.deepEqual(paths, ['/voice/sessions/call/entries/entry/replay', '/media/clip%2Fid/audio/download']);
  assert.deepEqual(chunks, [1, 2, 3]);

  for (const replay of [
    { scope: 'session', status: 'available', mediaId: 'whole-call' },
    { scope: 'message', status: 'preparing' },
    {
      scope: 'message',
      status: 'available',
      entryId: 'other',
      mediaId: 'clip'
    }
  ]) {
    let aborted = false;
    let requests = 0;
    const unavailable = new VoiceSessionsClient({
      request: async () => {
        requests++;

        return Response.json({ sessionId: 'call', entryId: 'entry', ...replay });
      }
    });

    await assert.rejects(unavailable.exportEntryRecording('call', 'entry', new WritableStream({
      abort() {
        aborted = true;
      }
    })));
    assert.equal(aborted, true);
    assert.equal(requests, 1);
  }
});

test('recording exports stream ordered bytes with normal authentication and abort incomplete files', async () => {
  const bytes: number[] = [];
  let closed = false;
  const client = new VoiceSessionsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/voice/sessions/session/recordings/export?kind=full_call');
      assert.equal(token, 'test-token');
      assert.equal(init.method, 'GET');

      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Uint8Array.of(1, 2));
          controller.enqueue(Uint8Array.of(3));
          controller.close();
        }
      }));
    }
  });

  await client.exportRecordings('session', 'full_call', new WritableStream({
    write(chunk) {
      bytes.push(...chunk);
    },
    close() {
      closed = true;
    }
  }), { token: 'test-token' });

  assert.deepEqual(bytes, [1, 2, 3]);
  assert.equal(closed, true);

  let aborted = false;
  const denied = new VoiceSessionsClient({ request: async () => new Response('', { status: 403 }) });

  await assert.rejects(denied.exportRecordings('session', 'full_call', new WritableStream({
    abort() {
      aborted = true;
    }
  })));
  assert.equal(aborted, true);
});

test('call tools preserve omitted inheritance and explicit empty selection on the wire', () => {
  for (const tools of [undefined, [], [{ name: 'memory' }]]) {
    const sent: string[] = [];
    const session = new LiveVoiceSession({ send: data => sent.push(String(data)), bufferedAmount: 0, close() {} }, () => {});
    session.configure({
      conversationId: 'conversation',
      modelId: 'openai:gpt-live-1.1',
      tools,
      voiceInstructions: 'Speak Spanish.'
    });

    assert.deepEqual(JSON.parse(sent[0]).payload.tools, tools);
    assert.equal(JSON.parse(sent[0]).payload.voiceInstructions, 'Speak Spanish.');

    session.transportClosed();
  }
});

test('catalog falls back only for old-server endpoints and never invents Live models', async () => {
  const paths: string[] = [];
  const client = new VoiceSessionsClient({
    request: async path => {
      paths.push(path);

      return path === '/voice/models' ? new Response('', { status: 404 }) : Response.json({
        providers: [
          {
            name: 'google',
            enabled: true,
            defaultModel: 'gemini-live',
            models: [{ id: 'gemini-live', displayName: 'Gemini' }],
            voices: [{ id: 'voice', displayName: 'Voice' }],
            defaultVoice: 'voice',
          }
        ]
      });
    }
  });
  const result = await client.getModels();

  assert.deepEqual(paths, ['/voice/models', '/realtime/providers']);
  assert.equal(result.models[0].runtime, 'realtime');
  assert.equal(result.models[0].websocketRoute, '/realtime');

  const unauthorized = new VoiceSessionsClient({ request: async () => new Response('', { status: 401 }) });

  await assert.rejects(unauthorized.getModels());
});

test('voice protocol gates audio, fences stale callbacks, and mutes before provider acknowledgment', () => {
  const sent: Array<string | Uint8Array> = [];
  const events: string[] = [];
  const session = new LiveVoiceSession({ send: data => sent.push(data), bufferedAmount: 0, close: () => undefined }, event => events.push(event.type));
  session.configure({ conversationId: 'conversation', modelId: 'openai:gpt-live-1.1' });
  session.audio(Uint8Array.of(1, 0), 0);

  assert.equal(sent.length, 1);

  const event = ready;
  session.accept(JSON.stringify(event));
  session.muteMicrophone(true);
  session.audio(Uint8Array.of(1, 0), 0);

  assert.deepEqual([...decodeVoiceAudioFrame(sent.at(-1) as Uint8Array).pcm], [0, 0]);

  session.accept(JSON.stringify({
    ...event,
    type: 'voice.audio.delta',
    epoch: 1,
    sequence: 2
  }));

  assert.deepEqual(events, ['voice.session.ready']);

  session.close();
  session.audio(Uint8Array.of(2, 0), 10);

  assert.equal(JSON.parse(sent.at(-1) as string).type, 'voice.session.close');
});

test('Live readiness verifies requested conversation, model, voice and effective PCM', () => {
  for (const event of [
    { ...ready, conversationId: 'foreign' },
    { ...ready, epoch: 0 },
    { ...ready, payload: { ...ready.payload, voice: 'other' } },
    { ...ready, payload: { ...ready.payload, model: { ...ready.payload.model, id: 'other' } } },
    {
      ...ready,
      payload: {
        ...ready.payload,
        model: { ...ready.payload.model, audio: { ...ready.payload.model.audio, sampleRate: 48_000 } }
      }
    },
  ]) {
    const session = new LiveVoiceSession({ send() {}, bufferedAmount: 0, close() {} }, () => {});
    session.configure({ conversationId: 'conversation', modelId: 'openai:gpt-live-1.1', voice: 'marin' });

    assert.throws(() => session.accept(JSON.stringify(event)), /readiness/);
    assert.equal(session.ready, false);
  }
});

test('typed input requires a matching root acknowledgment from the current provider epoch', async () => {
  const sent: string[] = [];
  const session = new LiveVoiceSession({
    send(data) {
      if (typeof data === 'string')
        sent.push(data);
    },
    bufferedAmount: 0,
    close() {}
  }, () => {});
  session.configure({ conversationId: 'conversation', modelId: 'openai:gpt-live-1.1' });
  session.accept(JSON.stringify(ready));
  let settled = false;
  const delivery = session.text('Correct the task').then(() => {
    settled = true;
  });
  const commandId = JSON.parse(sent.at(-1)!).id;
  session.accept(JSON.stringify({
    ...ready,
    type: 'voice.command.accepted',
    sequence: 2,
    payload: { commandId }
  }));
  session.accept(JSON.stringify({
    ...ready,
    type: 'voice.command.accepted',
    epoch: 1,
    sequence: 3,
    commandId,
    payload: {}
  }));

  await Promise.resolve();

  assert.equal(settled, false);

  session.accept(JSON.stringify({
    ...ready,
    type: 'voice.command.accepted',
    sequence: 3,
    commandId,
    payload: {}
  }));

  await delivery;

  assert.equal(settled, true);
});

test('uncertain typed delivery rejects without resending after timeout or disconnect', async () => {
  const sent: unknown[] = [];
  const session = new LiveVoiceSession({
    send(data) {
      sent.push(data);
    },
    bufferedAmount: 0,
    close() {}
  }, () => {}, { commandTimeoutMs: 20 });
  session.configure({ conversationId: 'conversation', modelId: 'openai:gpt-live-1.1' });
  session.accept(JSON.stringify(ready));

  await assert.rejects(session.text('One action'), /not confirmed/);
  assert.equal(sent.length, 2);

  const pending = assert.rejects(session.text('Another action'), /disconnect/);
  session.transportClosed();

  await pending;

  assert.equal(sent.length, 3);
  await assert.rejects(session.text('No active voice'), /not ready/);
});

test('serialized command limits include JSON escaping and closed audio never plays', async () => {
  const sent: unknown[] = [];
  const events: string[] = [];
  const session = new LiveVoiceSession({
    send(data) {
      sent.push(data);
    },
    bufferedAmount: 0,
    close() {}
  }, event => events.push(event.type));
  session.configure({ conversationId: 'conversation', modelId: 'openai:gpt-live-1.1' });
  session.accept(JSON.stringify(ready));

  await assert.rejects(session.text('\u0000'.repeat(3000)), /limit/);
  assert.equal(sent.length, 1);
  assert.throws(() => session.audio(new Uint8Array(4802), 0), /paced/);

  session.close();
  session.accept(JSON.stringify({
    ...ready,
    type: 'voice.audio.delta',
    sequence: 2,
    payload: { audio: 'AAA=' }
  }));

  assert.deepEqual(events, ['voice.session.ready']);
});

test('cancellation after RTC admission closes the session before provider readiness', () => {
  const sent: string[] = [];
  const session = new LiveVoiceSession({ send: data => sent.push(String(data)), bufferedAmount: 0, close() {} }, () => {});
  session.configure({ conversationId: 'conversation', modelId: 'openai:gpt-live-1.1' });
  session.accept(JSON.stringify({
    ...ready,
    type: 'voice.session.media',
    payload: {
      grant: {
        transport: 'webrtc',
        mediaGeneration: 1,
        url: 'wss://rtc.example',
        token: 'fixture',
        room: 'room',
        identity: 'app',
        assistantIdentity: 'worker',
        assistantTrack: 'assistant',
        microphoneTrack: 'mic',
      }
    }
  }));

  assert.equal(session.ready, false);

  session.close();
  session.close();
  const command = JSON.parse(sent.at(-1)!);

  assert.equal(command.type, 'voice.session.close');
  assert.equal(command.sessionId, 'session');
  assert.equal(sent.length, 2);
});
