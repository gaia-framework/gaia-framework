import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { type AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { describe, it } from 'mocha';
import { liveCase, rejectedWebSocket } from '../../acceptance/voice/support/TranscriptionScenario.js';

async function fixture(run: (base: string) => Promise<void>) {
    const server = createServer();
    const sockets = new WebSocketServer({ noServer: true });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    server.on('upgrade', (request, socket, head) => {
        if (request.headers.origin !== base) {
            socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
            return;
        }
        if (request.url === '/reject') {
            socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n');
            return;
        }
        assert.equal(request.url, '/realtime/transcriptions');
        sockets.handleUpgrade(request, socket, head, client => sockets.emit('connection', client));
    });
    sockets.on('connection', socket => {
        socket.on('message', (raw, binary) => {
            if (binary)
                return;
            const value: unknown = JSON.parse(raw.toString());
            assert(value !== null && typeof value === 'object' && 'type' in value);
            if (value.type === 'transcription.configure')
                socket.send(JSON.stringify({ type: 'transcription.configured', model: 'fixture/transcription', sequence: 1 }));
            if (value.type === 'transcription.stop') {
                socket.send(JSON.stringify({ type: 'transcription.final', text: 'blue robot', sequence: 2 }));
                socket.send(JSON.stringify({ type: 'transcription.stopped', complete: true, sequence: 3 }));
            }
        });
    });
    try {
        await run(base);
    }
    finally {
        for (const socket of sockets.clients)
            socket.terminate();
        await new Promise<void>((resolve, reject) => sockets.close(error => error ? reject(error) : resolve()));
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}

describe('Transcription scenario browser Origin normalization', function () {
    this.timeout(5000);
    for (const suffix of ['/', '/configured/backend/path']) {
        it(`uses an origin-only header for a successful synthetic socket with base suffix ${suffix}`, () => fixture(async (base) => {
            const result = await liveCase(base + suffix, 'fixture-session=local', Buffer.alloc(48), { model: 'fixture/transcription' }, { timeoutMs: 1500 });
            assert.equal(result.status, 'passed', result.category);
            assert.equal(result.complete, true);
        }));
        it(`observes expected authentication rejection with base suffix ${suffix}`, () => fixture(async (base) => {
            await rejectedWebSocket(base + suffix, {}, 401, '/reject');
        }));
    }
});
