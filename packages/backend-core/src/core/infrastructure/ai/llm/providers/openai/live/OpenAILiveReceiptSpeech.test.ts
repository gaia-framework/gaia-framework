import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import OpenAI from 'openai';
import { WebSocketServer, type WebSocket } from 'ws';
import { OPENAI_LIVE_MODEL } from './OpenAILiveConfig.js';
import { synthesizeLiveReceipt } from './OpenAILiveReceiptSpeech.js';

type Command = { type: string; audio?: string; session?: { model: string; store: boolean; audio: { output: { voice: string } } } };
const text = 'Six tacos, one without cheese.';
const speech = Buffer.from([0, 4, 0, 2]);
const quiet = Buffer.alloc(48_000);

function nextCommand(socket: WebSocket): Promise<Command> {
  return once(socket, 'message').then(([data]) => JSON.parse(data.toString()) as Command);
}

function sendAudio(socket: WebSocket, pcm: Buffer): void {
  socket.send(JSON.stringify({ type: 'session.output_audio.delta', delta: pcm.toString('base64') }));
}

function sendCaption(socket: WebSocket, delta: string): void {
  socket.send(JSON.stringify({ type: 'session.output_transcript.delta', delta }));
}

describe('isolated GPT Live receipt speech', () => {
  let server: WebSocketServer;

  afterEach(async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  async function fixture() {
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');

    const client = new OpenAI({
      apiKey: 'disposable-test', organization: 'org-test', project: 'project-test',
      baseURL: `http://127.0.0.1:${address.port}/v1`
    });
    const controller = new AbortController();
    const connected = once(server, 'connection');
    const result = synthesizeLiveReceipt(client, 'halo', text, controller.signal);
    const [socket, request] = await connected as [WebSocket, IncomingMessage];
    const command = await nextCommand(socket);
    assert.equal(command.type, 'session.start');
    assert(command.session);

    const acknowledge = (session = command.session) => socket.send(JSON.stringify({ type: 'session.started', session }));
    const close = () => socket.send(JSON.stringify({ type: 'session.closed', reason: 'close_requested' }));
    return { socket, request, start: command.session, result, controller, acknowledge, close };
  }

  it('keeps the selected voice and project and waits for the final words and trailing PCM', async () => {
    const f = await fixture();
    assert.equal(f.request.headers['openai-organization'], 'org-test');
    assert.equal(f.request.headers['openai-project'], 'project-test');
    assert.equal(f.start.model, OPENAI_LIVE_MODEL);
    assert.equal(f.start.audio.output.voice, 'halo');
    assert.equal(f.start.store, false);
    f.acknowledge();

    const firstClock = nextCommand(f.socket);
    sendAudio(f.socket, speech);
    sendCaption(f.socket, 'Six tacos,');
    sendAudio(f.socket, quiet);
    const clock = await firstClock;
    assert.equal(clock.type, 'session.input_audio.append');
    assert.deepEqual(Buffer.from(clock.audio!, 'base64'), Buffer.alloc(2400));

    const closing = nextCommand(f.socket);
    const softEnding = Buffer.alloc(9_600);
    softEnding.writeInt16LE(6, softEnding.length - 2);
    sendAudio(f.socket, Buffer.concat([speech, softEnding]));
    sendCaption(f.socket, ' one without cheese.');
    sendAudio(f.socket, quiet);
    assert.equal((await closing).type, 'session.close');
    f.close();
    assert.deepEqual(await f.result, Buffer.concat([speech, quiet, speech, softEnding, quiet.subarray(0, 180 * 48)]));
  });

  it('rejects a substituted voice before accepting output', async () => {
    const f = await fixture();
    const failed = assert.rejects(f.result, /Unexpected Live receipt session configuration/);
    f.acknowledge({ ...f.start, audio: { ...f.start.audio, output: { voice: 'marin' } } });
    await failed;
  });

  it('rejects a missing session description without throwing from a socket callback', async () => {
    const f = await fixture();
    const failed = assert.rejects(f.result, /Unexpected Live receipt session configuration/);
    f.socket.send(JSON.stringify({ type: 'session.started' }));
    await failed;
  });

  it('rejects transcript data received before the session confirms its voice', async () => {
    const f = await fixture();
    const failed = assert.rejects(f.result, /Live receipt transcript before session start/);
    sendCaption(f.socket, text);
    await failed;
  });

  it('discards new speech received while awaiting the close acknowledgment', async () => {
    const f = await fixture();
    f.acknowledge();
    const closing = nextCommand(f.socket);
    sendCaption(f.socket, text);
    sendAudio(f.socket, Buffer.concat([speech, quiet]));
    assert.equal((await closing).type, 'session.close');
    const failed = assert.rejects(f.result, /Incomplete Live receipt/);
    sendAudio(f.socket, speech);
    f.close();
    await failed;
  });

  it('aborts and closes the isolated socket when the caller leaves', async () => {
    const f = await fixture();
    f.acknowledge();
    const closed = once(f.socket, 'close');
    const failed = assert.rejects(f.result, /caller left/);
    f.controller.abort(new Error('caller left'));
    await failed;
    await closed;
  });
});
