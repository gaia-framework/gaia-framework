import assert from 'node:assert/strict';
import { it as test, afterEach } from 'mocha';
import type { WebSocket } from 'ws';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse())
        await cleanup();
});

import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { generateFixture, wavePcm } from '../../../acceptance/voice/fixtures/SyntheticSpeech.js';
import { liveCase } from '../../../acceptance/voice/support/TranscriptionScenario.js';

async function socketCase(onConnection: (socket: WebSocket) => void) {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    cleanups.push(() => new Promise<void>(resolve => {
        for (const client of server.clients)
            client.terminate();
        server.close(() => resolve());
    }));
    server.on('connection', onConnection);
    const address = server.address();
    assert(address && typeof address !== 'string');
    return `http://127.0.0.1:${address.port}`;
}

test('acceptance harness catches malformed provider events instead of hanging', async () => {
    const base = await socketCase(socket => socket.once('message', () => socket.send('{invalid')));
    const result = await liveCase(base, '', Buffer.alloc(4800), { model: 'gpt-live-transcribe' });
    assert.equal(result.status, 'failed');
    assert.equal(result.category, 'SyntaxError');
});

test('transcription rejects nonpositive event sequences', async () => {
    const base = await socketCase(socket => socket.once('message', () => socket.send(JSON.stringify({
        type: 'transcription.configured', model: 'gpt-live-transcribe', sequence: 0
    }))));
    const result = await liveCase(base, '', Buffer.alloc(4800), { model: 'gpt-live-transcribe' });
    assert.equal(result.status, 'failed');
    assert.equal(result.category, 'AssertionError');
});

test('a stopped event cannot pass cancellation before input is admitted', async () => {
    const base = await socketCase(socket => socket.once('message', () => socket.send(JSON.stringify({
        type: 'transcription.stopped', complete: false, sequence: 1
    }))));
    const result = await liveCase(base, '', Buffer.alloc(4800), { model: 'gpt-live-transcribe' }, { cancel: true });
    assert.equal(result.status, 'failed');
    assert.equal(result.category, 'AssertionError');
});

test('acceptance harness stops paced audio after a terminal callback', async () => {
    let audioFrames = 0;
    const base = await socketCase(socket => socket.on('message', (_data, binary) => {
        if (!binary) {
            socket.send(JSON.stringify({ type: 'transcription.configured', model: 'gpt-live-transcribe', sequence: 1 }));
            return;
        }
        audioFrames++;
        socket.send(JSON.stringify({ type: 'transcription.failure', code: 'speech_provider_unavailable', sequence: 2 }));
    }));
    const result = await liveCase(base, '', Buffer.alloc(48000), { model: 'gpt-live-transcribe' });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(result.status, 'unverified');
    assert.equal(audioFrames, 1);
});

(process.platform === 'win32' ? test : test.skip)('fixture synthesis uses the system executable and preserves quoted paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-transcription-fixture-test-'));
    try {
        const path = join(directory, "synthetic ' audio.wav");
        await generateFixture(path, false, "A quoted ' reference phrase for the audio test.");
        const wav = await readFile(path);
        assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
        assert.ok(wavePcm(wav).length > 4800);
    }
    finally {
        await rm(directory, { recursive: true, force: true });
    }
});
