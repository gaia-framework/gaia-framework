import assert from 'node:assert/strict';
import test from 'node:test';
import { AssistantsClient } from '../src/clients/AssistantsClient.js';
import { ConversationsClient } from '../src/clients/ConversationsClient.js';
import type { RequestOptions } from '../src/types/index.js';
import type { Transport } from '../src/transport/index.js';

interface Clients {
  conversations: ConversationsClient;
  assistants: AssistantsClient;
}

const operations: Array<{
  name: string;
  invoke(clients: Clients, options: RequestOptions): Promise<unknown>;
}> = [
  { name: 'list conversations', invoke: (c, o) => c.conversations.getConversations(undefined, o) },
  { name: 'get recall preference', invoke: (c, o) => c.conversations.getRecallPreference(o) },
  { name: 'update recall preference', invoke: (c, o) => c.conversations.updateRecallPreference(true, o) },
  { name: 'create conversation', invoke: (c, o) => c.conversations.createConversation({ title: 'Fixture', model: 'fixture' }, o) },
  { name: 'get conversation', invoke: (c, o) => c.conversations.getConversationById('conversation-id', o) },
  { name: 'update conversation', invoke: (c, o) => c.conversations.updateConversation({ conversationId: 'conversation-id', title: 'Fixture' }, o) },
  { name: 'change model', invoke: (c, o) => c.conversations.updateConversationModel('conversation-id', 'fixture', o) },
  { name: 'delete conversation', invoke: (c, o) => c.conversations.deleteConversation('conversation-id', o) },
  { name: 'clear conversation', invoke: (c, o) => c.conversations.clearConversationContext('conversation-id', o) },
  { name: 'mark conversation read', invoke: (c, o) => c.conversations.markConversationRead('conversation-id', undefined, o) },
  { name: 'list assistants', invoke: (c, o) => c.assistants.getAssistants(o) },
  { name: 'get assistant', invoke: (c, o) => c.assistants.getAssistant('assistant-id', o) },
  { name: 'create assistant', invoke: (c, o) => c.assistants.createAssistant({ name: 'Fixture', description: 'Fixture', model: 'fixture', instructions: 'Fixture' }, o) },
  { name: 'delete assistant', invoke: (c, o) => c.assistants.deleteAssistant('assistant-id', o) },
  { name: 'update assistant', invoke: (c, o) => c.assistants.updateAssistant('assistant-id', { name: 'Fixture' }, o) },
];

for (const operation of operations) {
  test(`${operation.name} forwards cancellation and preserves the token override`, async () => {
    const controller = new AbortController();
    const transport: Transport = {
      async request(_path, init, token) {
        assert.equal(init.signal, controller.signal);
        assert.equal(token, 'delegated-token');

        controller.abort();
        init.signal.throwIfAborted();

        assert.fail('An aborted operation must reject');
      },
    };
    const clients = {
      conversations: new ConversationsClient(transport),
      assistants: new AssistantsClient(transport),
    };

    await assert.rejects(operation.invoke(clients, {
      token: 'delegated-token',
      signal: controller.signal,
    }), { name: 'AbortError' });
  });
}
