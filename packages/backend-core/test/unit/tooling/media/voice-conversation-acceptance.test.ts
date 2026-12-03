import assert from 'node:assert/strict';
import { it as test, afterEach } from 'mocha';
import sinon from 'sinon';

const sandbox = sinon.createSandbox();

afterEach(() => sandbox.restore());

import { createVoiceConversation } from '../../../acceptance/voice/support/VoiceConversation.js';

for (const model of ['fixture/chat-a', 'fixture/chat-b']) {
    for (const wrapped of [false, true]) {
        test(`creates ${model} conversation with ${wrapped ? 'wrapped' : 'direct'} response`, async () => {
            const fetchMock = sandbox.stub(globalThis, 'fetch').callsFake(async (url, options) => {
                assert.equal(String(url), 'http://127.0.0.1/api/v1/conversations');
                assert.equal(JSON.parse(String(options?.body)).model, model);
                return new Response(JSON.stringify(wrapped ? { conversation: { id: 'created' } } : { id: 'created' }), { status: 200 });
            });
            assert.equal(await createVoiceConversation({ base: 'http://127.0.0.1', headers: {}, model }), 'created');
            assert.equal(fetchMock.callCount, 1);
        });
    }
}

test('rejects a missing conversation ID before opening a voice session', async () => {
    sandbox.stub(globalThis, 'fetch').resolves(new Response('{}', { status: 200 }));
    await assert.rejects(createVoiceConversation({ base: 'http://127.0.0.1', headers: {}, model: 'fixture/chat-a' }), /Created conversation ID/);
});
