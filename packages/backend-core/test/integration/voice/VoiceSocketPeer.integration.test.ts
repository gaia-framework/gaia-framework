import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { describe, it } from 'mocha';
import { type VoiceModel, type VoiceSessionEvent } from '../../../../core-sdk/src/voice/VoiceModels.js';
import { VoiceSocketPeer, type VoicePeerSettings } from '../../acceptance/voice/support/VoiceSocketPeer.js';
import { decodeVoiceAudioFrame, type VoiceAudioFrame } from '../../../../core-sdk/src/voice/VoiceAudioFrame.js';

const model: VoiceModel = {
    id: 'fixture/live', displayName: 'Local socket fixture', provider: 'fixture', providerModel: 'live',
    runtime: 'live', protocolVersion: 1, websocketRoute: '/live', defaultVoice: 'fixture',
    voices: [{ id: 'fixture', displayName: 'Fixture' }],
    audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
    capabilities: { continuousAudio: true, delegatedWork: true, textContext: true, assistantRecording: true, fullCallRecording: false },
    availability: { configured: true, access: 'unverified' }
};

interface Command {
    type: string;
    id: string;
    payload: Record<string, unknown>;
}

function command(raw: WebSocket.RawData): Command {
    const parsed: unknown = JSON.parse(raw.toString());
    assert(parsed !== null && typeof parsed === 'object' && 'type' in parsed && 'id' in parsed && 'payload' in parsed);
    assert(typeof parsed.type === 'string' && typeof parsed.id === 'string');
    assert(parsed.payload !== null && typeof parsed.payload === 'object' && !Array.isArray(parsed.payload));
    return { type: parsed.type, id: parsed.id, payload: parsed.payload as Record<string, unknown> };
}

function event(type: string, sequence: number, payload: Record<string, unknown>, commandId?: string): VoiceSessionEvent {
    return { version: 1, type, sequence, sessionId: 'fixture-session', epoch: 2, generation: 1,
        conversationId: 'fixture-conversation', payload, ...(commandId ? { commandId } : {}) };
}

async function fixture(run: (peer: VoiceSocketPeer, commands: Command[]) => Promise<void>, receive: (socket: WebSocket, command: Command) => void | Promise<void>,
    options: { audio?: (frame: VoiceAudioFrame) => void; settings?: Partial<VoicePeerSettings> } = {}) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const errors: Error[] = [];
    const commands: Command[] = [];
    server.on('connection', (socket, request) => {
        assert.equal(request.url, '/live');
        assert.equal(request.headers.authorization, 'Bearer fixture-token');
        socket.on('message', (raw, binary) => {
            if (binary && options.audio) {
                options.audio(decodeVoiceAudioFrame(Buffer.from(raw as Buffer)));
                return;
            }
            assert.equal(binary, false);
            const received = command(raw);
            commands.push(received);
            void Promise.resolve().then(() => receive(socket, received)).catch(error => {
                errors.push(error instanceof Error ? error : new Error('Fixture callback failed'));
                socket.terminate();
            });
        });
    });
    const peer = new VoiceSocketPeer({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        token: 'fixture-token', conversationId: 'fixture-conversation', modelId: model.id, transport: 'websocket', ...options.settings });
    try {
        await run(peer, commands);
    }
    finally {
        await peer.disconnect();
        for (const socket of server.clients)
            socket.terminate();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    assert.deepEqual(errors, []);
}

describe('Voice acceptance peer using the real SDK over a local socket', function () {
    this.timeout(5000);
    it('sends non-silent paced speech with ordered sample offsets and an explicit subagent capability', async () => {
        const frames: VoiceAudioFrame[] = [];
        await fixture(async (peer, commands) => {
            await peer.connect();
            await assert.rejects(peer.speak(new Uint8Array(1)), /complete PCM16/);
            await peer.speak(Buffer.alloc(1920, 1));
            await peer.wait(() => frames.length >= 52, 'speech and trailing silence', 1000);
            await peer.wait(() => frames.length >= 55, 'muted capture resumes after speech', 1000);
            assert(frames.slice(0, 2).every(frame => frame.pcm.some(byte => byte !== 0)));
            assert(frames.slice(2).every(frame => frame.pcm.every(byte => byte === 0)));
            assert.deepEqual(frames.map(frame => frame.sequence), frames.map((_, index) => index));
            assert.deepEqual(frames.map(frame => frame.sampleOffset), frames.map((_, index) => index * 480));
            assert(frames[1].capturedAtMs - frames[0].capturedAtMs >= 15, 'Audio must be paced, not burst uploaded');
            assert(commands.some(item => item.type === 'voice.microphone.mute' && item.payload.muted === false));
        }, (socket, received) => {
            if (received.type === 'voice.session.configure') {
                assert.deepEqual(received.payload.clientCapabilities, { transports: ['websocket'], subagents: true });
                socket.send(JSON.stringify(event('voice.session.ready', 1, { model, voice: 'fixture' })));
            }
        }, { audio: frame => frames.push(frame), settings: { supportsSubagents: true, syntheticKeepalive: true } });
    });
    it('binds Ready, confirms the matching text command, counts received PCM and acknowledges End', () => fixture(async (peer, commands) => {
        await peer.connect();
        assert.deepEqual(peer.session.sessionIdentity, { sessionId: 'fixture-session', epoch: 2, generation: 1 });
        await peer.session.text('Local synthetic check');
        await peer.wait(() => peer.audioBytes === 8, 'fixture output', 1000);
        await peer.end();
        assert(peer.events.some(item => item.type === 'voice.session.closed'));
        assert.equal(peer.session.ready, false);
        assert.equal(commands.filter(item => item.type === 'voice.session.configure').length, 1);
        assert.equal(commands.filter(item => item.type === 'voice.session.close').length, 1);
    }, async (socket, received) => {
        if (received.type === 'voice.session.configure') {
            assert.equal(received.payload.conversationId, 'fixture-conversation');
            assert.equal(received.payload.modelId, model.id);
            socket.send(JSON.stringify(event('voice.session.ready', 1, { model, voice: 'fixture' })));
        }
        else if (received.type === 'voice.input.text') {
            assert.equal(received.payload.text, 'Local synthetic check');
            socket.send(JSON.stringify(event('voice.command.accepted', 2, {}, received.id)));
            socket.send(JSON.stringify({ ...event('voice.audio.delta', 3, { audio: Buffer.alloc(40).toString('base64') }), sessionId: 'stale-session' }));
            socket.send(JSON.stringify(event('voice.audio.delta', 4, { audio: Buffer.alloc(8).toString('base64') })));
        }
        else if (received.type === 'voice.session.close') {
            socket.send(JSON.stringify(event('voice.session.closed', 5, {})));
        }
    }));
    it('does not treat an unrelated command acknowledgement as delivery confirmation', () => fixture(async (peer) => {
        await peer.connect();
        let settled = false;
        const input = peer.session.text('Require bound acknowledgement').then(() => {
            settled = true;
        });
        await delay(25);
        assert.equal(settled, false, 'An unrelated command ID must leave input pending');
        await input;
        assert.equal(settled, true);
    }, async (socket, received) => {
        if (received.type === 'voice.session.configure')
            socket.send(JSON.stringify(event('voice.session.ready', 1, { model, voice: 'fixture' })));
        if (received.type === 'voice.input.text') {
            socket.send(JSON.stringify(event('voice.command.accepted', 2, {}, 'unrelated-command')));
            await delay(70);
            socket.send(JSON.stringify(event('voice.command.accepted', 3, {}, received.id)));
        }
    }));
    it('waits for new audible output after a result boundary instead of accepting an earlier quiet reply', () => fixture(async (peer) => {
        await peer.connect();
        await peer.waitForOutputQuiet();
        const boundary = peer.events.length;
        await peer.session.text('Second result');
        const started = Date.now();
        await peer.waitForOutputQuiet(boundary);
        assert(Date.now() - started >= 2100, 'Old output and the new silent packet cannot satisfy the result fence');
    }, async (socket, received) => {
        if (received.type === 'voice.session.configure') {
            socket.send(JSON.stringify(event('voice.session.ready', 1, { model, voice: 'fixture' })));
            socket.send(JSON.stringify(event('voice.audio.delta', 2, { audio: Buffer.alloc(8, 1).toString('base64') })));
        }
        if (received.type === 'voice.input.text') {
            socket.send(JSON.stringify(event('voice.command.accepted', 3, {}, received.id)));
            socket.send(JSON.stringify(event('voice.audio.delta', 4, { audio: Buffer.alloc(4800).toString('base64') })));
            await delay(200);
            socket.send(JSON.stringify(event('voice.audio.delta', 5, { audio: Buffer.alloc(8, 1).toString('base64') })));
        }
    })).timeout(8000);
    it('rejects model readiness with an unsupported audio format before enabling input', () => fixture(async (peer, commands) => {
        const started = Date.now();
        await assert.rejects(peer.connect(), /Invalid voice protocol event/);
        assert(Date.now() - started < 1000, 'Malformed Ready must fail without its long admission deadline');
        assert.equal(peer.session.ready, false);
        assert(!commands.some(item => item.type === 'voice.microphone.mute'));
    }, (socket, received) => {
        if (received.type === 'voice.session.configure')
            socket.send(JSON.stringify(event('voice.session.ready', 1, { model: { ...model, audio: { ...model.audio, sampleRate: 48000 } }, voice: 'fixture' })));
    }));
    it('fails promptly when the socket closes before Ready', () => fixture(async (peer) => {
        const started = Date.now();
        await assert.rejects(peer.connect(), /disconnected/);
        assert(Date.now() - started < 1000);
        assert.equal(peer.session.ready, false);
        await assert.rejects(peer.end(), /disconnected|closed|End/i);
    }, (socket, received) => {
        if (received.type === 'voice.session.configure')
            socket.close();
    }));
    it('rejects an unacknowledged text command on transport loss', () => fixture(async (peer) => {
        await peer.connect();
        const started = Date.now();
        await assert.rejects(peer.session.text('Pending input'), /delivery was not confirmed before disconnect/);
        assert(Date.now() - started < 1000, 'Transport loss must reject pending input before command timeout');
    }, async (socket, received) => {
        if (received.type === 'voice.session.configure')
            socket.send(JSON.stringify(event('voice.session.ready', 1, { model, voice: 'fixture' })));
        if (received.type === 'voice.input.text') {
            await delay(20);
            socket.close();
        }
    }));
});
