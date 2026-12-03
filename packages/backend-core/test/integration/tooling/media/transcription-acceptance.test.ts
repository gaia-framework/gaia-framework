import assert from 'node:assert/strict';
import { it as test } from 'mocha';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { rejectedWebSocket } from '../../../acceptance/voice/support/TranscriptionScenario.js';

for (const closeCode of [1000, 1008]) {
    test(`rejection helper settles when the socket closes with ${closeCode}`, async () => {
        const server = createServer();
        const sockets = new WebSocketServer({ server });
        sockets.on('connection', ws => ws.close(closeCode));
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        assert(address && typeof address !== 'string');
        const base = `http://127.0.0.1:${address.port}`;
        try {
            if (closeCode === 1008)
                await rejectedWebSocket(base, {}, 1008);
            else
                await assert.rejects(rejectedWebSocket(base, {}, 403), /unexpected auth close/);
        }
        finally {
            for (const ws of sockets.clients)
                ws.terminate();
            await new Promise<void>(resolve => sockets.close(() => resolve()));
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });
}
