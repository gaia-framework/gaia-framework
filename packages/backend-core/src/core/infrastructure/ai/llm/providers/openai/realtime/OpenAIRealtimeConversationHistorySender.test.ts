import { expect } from 'chai';
import sinon from 'sinon';
import WebSocket from 'ws';
import { OpenAIRealtimeConversationHistorySender } from './OpenAIRealtimeConversationHistorySender.js';

describe('Realtime conversation history replay', () => {
  it('retains canonical message identity and ordinary replay text', () => {
    const socket = sinon.createStubInstance(WebSocket);
    const replay = new OpenAIRealtimeConversationHistorySender().send(socket, [{
      id: 'previous', role: 'assistant', content: [{ type: 'text', text: 'Private summary' }],
    }]);

    expect(replay[0]).to.include({ messageId: 'previous', text: 'Private summary', role: 'assistant' });
    const wire = JSON.parse(socket.send.firstCall.args[0] as string);

    expect(wire.item.content).to.deep.equal([{ type: 'output_text', text: 'Private summary' }]);
    expect(JSON.stringify(wire)).not.to.contain('sourcePolicy');
  });
});
