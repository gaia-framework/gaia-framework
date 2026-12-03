import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationsClient } from '../src/clients/ConversationsClient.js';
import type { UpdateConversationParams } from '../src/models/conversations/requests/ConversationsRequests.js';
import type { Transport } from '../src/transport/index.js';

test('conversation updates preserve the distinction between omitted, cleared and disabled delegation', async () => {
  for (const delegation of [undefined, null, { enabled: false }] satisfies UpdateConversationParams['delegation'][]) {
    let observedPath = '';
    let observedInit: RequestInit | undefined;
    const client = new ConversationsClient({
      request: async (path, init) => {
        observedPath = path;
        observedInit = init;
        return new Response(JSON.stringify({ message: 'Conversation updated successfully' }), { status: 200 });
      },
    } satisfies Transport);

    await client.updateConversation({ conversationId: 'conversation-1', title: 'Renamed', delegation });

    assert.equal(observedPath, '/conversations/conversation-1');
    assert.equal(observedInit?.method, 'PUT');
    const body = JSON.parse(String(observedInit?.body));
    assert.equal(body.title, 'Renamed');
    assert.equal(Object.hasOwn(body, 'delegation'), delegation !== undefined);
    if (delegation !== undefined) assert.deepEqual(body.delegation, delegation);
  }
});
