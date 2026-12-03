import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'mocha';
import OpenAI from 'openai';
import { providerRequestSignal } from '../../../acceptance/providers/support/ProviderAcceptanceConfiguration.ts';

it('cancels a provider stream that stalls after delivering HTTP headers', async function () {
    this.timeout(3000);
    const server = createServer((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: {"type":"response.output_text.delta","delta":"fixture"}\n\n');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    assert(address && typeof address !== 'string');
    try {
        const client = new OpenAI({ apiKey: 'synthetic-fixture-key', baseURL: `http://127.0.0.1:${address.port}`,
            maxRetries: 0, timeout: 2000, logLevel: 'off' });
        const signal = providerRequestSignal(250);
        const stream = await client.responses.create({ model: 'fixture', input: 'synthetic', stream: true, store: false }, { signal });
        let received = '';
        for await (const event of stream) {
            if (event.type === 'response.output_text.delta')
                received += event.delta;
        }
        assert.equal(signal.aborted, true, 'The request deadline must abort stalled body consumption');
        assert.equal(received, 'fixture', 'The deadline must cover body consumption after headers and an initial event');
    }
    finally {
        server.closeAllConnections();
        await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
    }
});
