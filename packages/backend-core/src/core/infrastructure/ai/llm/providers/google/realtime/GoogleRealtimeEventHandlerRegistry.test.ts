import { expect } from "chai";
import sinon from "sinon";
import type { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import type { ConnectionContextService } from "../../../../../../domain/ports/services/realtime/ConnectionContextService.js";
import type { WebSocketService } from "../../../../../../domain/ports/services/realtime/WebSocketService.js";
import { RealtimeWorkingContextRegistry } from "../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js";
import type { ToolExecutor } from "../../../../tools/base/ToolExecutor.js";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import type { GoogleRealtimeEventHandlerMap } from "./GoogleRealtimeEventHandlerMap.js";
import { GoogleRealtimeEventHandlerRegistry } from "./GoogleRealtimeEventHandlerREgistry.js";
import type { ServerEvent } from "./types.js";
import { MessageAppServiceImpl } from '../../../../../../application/services/messages/MessageAppServiceImpl.js';
import { ConversationServiceImpl } from '../../../../../../domain/services/conversations/ConversationServiceImpl.js';
import { DefaultContentMediaService } from '../../../../../../application/services/media/DefaultContentMediaService.js';
import { FunctionToolExecutor } from '../../../../tools/executors/FunctionToolExecutor.js';
import { ToolRegistry } from '../../../../tools/registry/ToolRegistry.js';
import { NewsTool } from '../../../../tools/implementations/search/NewsTool.js';

import { ConfigService } from '@gaia-framework/config';

function persistence() {
  const messages = sinon.createStubInstance(MessageAppServiceImpl);
  messages.saveMessage.callsFake(async message => ({ ...message, id: `saved-${Math.random()}` }) as never);
  const conversations = sinon.createStubInstance(ConversationServiceImpl);
  conversations.getConversation.resolves({ id: 'conversation' } as never);
  return [messages, conversations] as const;
}

describe("GoogleRealtimeEventHandlerRegistry", () => {
  async function fixture() {
    const logger = { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() } as unknown as LoggerService;
    const dispatcher = new EventDispatcher<GoogleRealtimeEventHandlerMap, ServerEvent>(logger, event => Object.keys(event)[0]);
    const execute = sinon.stub().resolves('done');
    const sendMessage = sinon.stub();
    const emit = sinon.stub();
    const media = sinon.createStubInstance(DefaultContentMediaService);
    media.storeBinaryMedia.resolves({ type: 'audio', mediaId: 'recording' });
    const registry = new GoogleRealtimeEventHandlerRegistry(dispatcher, logger, emit, sinon.stub(),
      { sendMessage } as WebSocketService, { execute } as ToolExecutor,
      { getUserId: () => 'owner', getConversationId: () => 'conversation' } as ConnectionContextService,
      new RealtimeWorkingContextRegistry(), ...persistence(), sinon.createStubInstance(ConfigService), sinon.createStubInstance(ToolRegistry), media);
    registry.configure('one', [{ name: 'lookup', description: 'Lookup' }]);

    registry.register();
    await dispatcher.dispatch({ setupComplete: {} }, 'one');

    emit.resetHistory();

    return { registry, dispatcher, execute, sendMessage, emit, media };
  }

  it('persists Workspace-derived transcript text normally across later turns', async () => {
    const { registry, dispatcher, emit } = await fixture();

    registry.configure('one', [{ name: 'gmail_read_message', description: 'Read message' }]);

    await dispatcher.dispatch(
      { toolCall: { functionCalls: [{ id: 'read', name: 'gmail_read_message', args: { messageId: 'one' } }] } },
      'one'
    );

    for (const text of ['Email summary', 'Later follow-up summary']) {
      await dispatcher.dispatch({ serverContent: { outputTranscription: { text }, turnComplete: true } }, 'one');
    }

    const saved = emit.args.map(([payload]) => payload.data).filter(event => event.type === 'conversation.message.persisted');

    expect(saved).to.have.length(2);
    expect(saved.map(event => event.message.content[0].text)).to.deep.equal(['Email summary', 'Later follow-up summary']);
    registry.clear('one');
    registry.configure('one', []);

    await dispatcher.dispatch({ serverContent: { outputTranscription: { text: 'Clean session' }, turnComplete: true } }, 'one');

    const latest = emit.args.map(([payload]) => payload.data).filter(event => event.type === 'conversation.message.persisted').at(-1);

    expect(latest.message.content[0]).not.to.have.property('sourcePolicy');
  });

  it('permits normal memory writes after Drive output and in new sessions', async () => {
    const { registry, dispatcher, execute } = await fixture();

    const tools = sinon.createStubInstance(ToolRegistry);
    const tool = sinon.createStubInstance(NewsTool);
    tools.findToolForFunction.returns(tool);
    tool.handle.resolves({ excerpt: 'private-workspace-content' });
    const executor = new FunctionToolExecutor(tools);
    execute.callsFake(params => executor.execute(params));
    const allowed = ['google_drive_read', 'create_memory', 'update_memory'].map(name => ({ name, description: name }));
    registry.configure('one', allowed);
    const callEvent = (id: string, name: string): ServerEvent => ({
      toolCall: {
        functionCalls: [{
          id, name,
          args: { content: 'private-workspace-content' }
        }]
      }
    });

    await dispatcher.dispatch(callEvent('read', 'google_drive_read'), 'one');
    await dispatcher.dispatch(callEvent('save', 'create_memory'), 'one');
    await dispatcher.dispatch(callEvent('update', 'update_memory'), 'one');

    sinon.assert.calledThrice(tool.handle);
    registry.clear('one');
    registry.configure('one', allowed);

    await dispatcher.dispatch(callEvent('replay-save', 'create_memory'), 'one');

    expect(tool.handle.callCount).to.equal(4);
    registry.clear('one');
    registry.configure('one', allowed);

    await dispatcher.dispatch(callEvent('clean-save', 'create_memory'), 'one');

    expect(tool.handle.callCount).to.equal(5);
  });

  it('completes text and audio before the delayed playback boundary without completing the turn twice', async () => {
    const { dispatcher, emit, media } = await fixture();
    await dispatcher.dispatch({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AQIDBA==' } }] },
        inputTranscription: { text: 'Question' }, outputTranscription: { text: 'Answer' }, generationComplete: true,
      }
    }, 'one');

    const output = () => emit.args.map(([payload]) => payload.data);

    expect(output().filter(e => e.type === 'response.done')).to.have.length(0);
    const completed = output().filter(e => e.type === 'conversation.entry.completed');

    expect(completed).to.have.length(2);
    expect(completed[1].message.content[1]).to.deep.equal({ type: 'audio', mediaId: 'recording' });

    await dispatcher.dispatch({ serverContent: { generationComplete: true } }, 'one');
    await dispatcher.dispatch({ serverContent: { turnComplete: true } }, 'one');

    expect(output().filter(e => e.type === 'conversation.entry.completed')).to.have.length(2);
    expect(output().at(-1).type).to.equal('response.done');
    sinon.assert.calledOnce(media.storeBinaryMedia);
  });

  it('does not mislabel a different PCM sample rate as a 24 kHz recording', async () => {
    const { dispatcher, emit, media } = await fixture();
    await dispatcher.dispatch({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=16000', data: 'AQIDBA==' } }] },
        outputTranscription: { text: 'Text' }, generationComplete: true, turnComplete: true,
      }
    }, 'one');

    sinon.assert.notCalled(media.storeBinaryMedia);
    expect(emit.args.some(([payload]) => payload.data.type === 'response.output_audio.delta')).to.equal(true);
  });

  it('preserves mixed audio, transcription, and completion in the same event', async () => {
    const { dispatcher, emit } = await fixture();
    await dispatcher.dispatch({
      serverContent: {
        modelTurn: {
          parts: [
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } },
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'BBBB' } }
          ]
        },
        inputTranscription: { text: 'Hello', finished: true },
        outputTranscription: { text: 'Hi' },
        turnComplete: true,
      }
    }, 'one');

    const output = emit.args.map(args => args[0].data);

    expect(output.filter(e => e.type === 'response.output_audio.delta')).to.have.length(2);
    expect(output.filter(e => e.type === 'conversation.entry.delta').map(e => [e.role, e.delta])).to.deep.equal([['user', 'Hello'], ['assistant', 'Hi']]);
    expect(output.filter(e => e.type === 'conversation.message.persisted').map(e => e.message.role)).to.deep.equal(['user', 'assistant']);
    expect(output.at(-1).type).to.equal('response.done');
  });

  it('retains transcript content alongside interruption', async () => {
    const { dispatcher, emit } = await fixture();
    await dispatcher.dispatch(
      { serverContent: { interrupted: true, inputTranscription: { text: 'Stop' }, outputTranscription: { text: 'Okay' } } },
      'one'
    );

    expect(emit.args.some(args => args[0].data.type === 'input_audio_buffer.speech_started')).to.equal(true);
    expect(emit.args.map(args => args[0].data).filter(e => e.type === 'conversation.entry.delta').map(e => e.delta)).to.deep.equal(['Okay', 'Stop']);
  });

  it('keeps final interrupted output on its old entry and the new input on the next turn', async () => {
    const { dispatcher, emit } = await fixture();
    await dispatcher.dispatch(
      { serverContent: { inputTranscription: { text: 'Count' }, outputTranscription: { text: 'One' } } },
      'one'
    );
    await dispatcher.dispatch(
      { serverContent: { interrupted: true, outputTranscription: { text: ' two' }, inputTranscription: { text: 'Stop' } } },
      'one'
    );
    await dispatcher.dispatch({ serverContent: { turnComplete: true } }, 'one');
    await dispatcher.dispatch({ serverContent: { outputTranscription: { text: 'Stopped' }, turnComplete: true } }, 'one');

    const saved = emit.args.map(([value]) => value.data).filter(e => e.type === 'conversation.message.persisted');

    expect(saved.map(e => e.message.content[0].text)).to.deep.equal(['Count', 'One two', 'Stop', 'Stopped']);
    expect(saved[1].entryStatus).to.equal('interrupted');
    expect(saved[2].turnId).to.equal(saved[3].turnId);
    expect(saved[1].turnId).not.to.equal(saved[2].turnId);
  });

  it('deduplicates concurrent tool execution and correlates the single response', async () => {
    const { dispatcher, execute, sendMessage } = await fixture();

    let resolve!: (value: string) => void;
    execute.returns(new Promise(done => { resolve = done; }));
    const event = { toolCall: { functionCalls: [{ id: 'id', name: 'lookup', args: {} }] } };
    const first = dispatcher.dispatch(event, 'one');
    const duplicate = dispatcher.dispatch(event, 'one');
    resolve('answer');

    await Promise.all([first, duplicate]);

    sinon.assert.calledOnce(execute);
    sinon.assert.calledOnceWithExactly(
      sendMessage,
      'one',
      { toolResponse: { functionResponses: [{ id: 'id', name: 'lookup', response: { output: '"answer"' } }] } }
    );
  });

  for (const action of ['cancel', 'close'] as const) it(`discards late tool results after ${action}`, async () => {
    const { registry, dispatcher, execute, sendMessage } = await fixture();

    let resolve!: (value: string) => void;
    execute.returns(new Promise(done => { resolve = done; }));
    const work = dispatcher.dispatch({ toolCall: { functionCalls: [{ id: 'id', name: 'lookup', args: {} }] } }, 'one');

    if (action === 'cancel') await dispatcher.dispatch({ toolCallCancellation: { ids: ['id'] } }, 'one');
    else registry.clear('one');

    resolve('private result');

    await work;

    sinon.assert.notCalled(sendMessage);
  });

  it('rejects unselected tools without executing them or leaking failures', async () => {
    const { dispatcher, execute, sendMessage } = await fixture();
    await dispatcher.dispatch({ toolCall: { functionCalls: [{ id: 'id', name: 'not_allowed', args: {} }] } }, 'one');

    sinon.assert.notCalled(execute);
    expect(sendMessage.firstCall.args[1].toolResponse.functionResponses[0]).to.deep.equal({ id: 'id', name: 'not_allowed', response: { error: 'Tool execution failed or was not authorized.' } });
  });

  it('isolates tool identities between connections', async () => {
    const { registry, dispatcher, execute } = await fixture();

    registry.configure('two', [{ name: 'lookup', description: 'Lookup' }]);

    await dispatcher.dispatch({ setupComplete: {} }, 'two');

    const event = { toolCall: { functionCalls: [{ id: 'same-id', name: 'lookup', args: {} }] } };

    await dispatcher.dispatch(event, 'one');
    await dispatcher.dispatch(event, 'two');

    sinon.assert.calledTwice(execute);
  });

  it('preserves substantial tool results while bounding aggregate retained output', async () => {
    const { dispatcher, execute, sendMessage } = await fixture();

    const output = 'x'.repeat(1024 * 1024);
    execute.resolves(output);

    await dispatcher.dispatch({ toolCall: { functionCalls: [{ id: 'first', name: 'lookup', args: {} }] } }, 'one');

    expect(sendMessage.firstCall.args[1].toolResponse.functionResponses[0].response.output).to.equal(JSON.stringify(output));

    await dispatcher.dispatch({ toolCall: { functionCalls: [{ id: 'second', name: 'lookup', args: {} }] } }, 'one');

    expect(sendMessage.lastCall.args[1].toolResponse.functionResponses[0].response.error).to.be.a('string');
  });
  it("handles setup immediately after registration and forwards the empty working context to tools", async () => {
    const logger = {
      debug: sinon.stub(),
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
    } as unknown as LoggerService;
    const dispatcher = new EventDispatcher<GoogleRealtimeEventHandlerMap, ServerEvent>(
      logger,
      event => Object.keys(event)[0] ?? "",
    );
    const workingContextRegistry = new RealtimeWorkingContextRegistry();
    const emit = sinon.stub();
    const execute = sinon.stub().resolves("done");
    const sendMessage = sinon.stub();
    const registry = new GoogleRealtimeEventHandlerRegistry(
      dispatcher,
      logger,
      emit,
      sinon.stub(),
      { sendMessage } as unknown as WebSocketService,
      { execute } as unknown as ToolExecutor,
      {
        getUserId: () => "user-1",
        getConversationId: () => "conversation-1",
      } as unknown as ConnectionContextService,
      workingContextRegistry,
      ...persistence(), sinon.createStubInstance(ConfigService), sinon.createStubInstance(ToolRegistry),
    );

    registry.register();

    registry.configure("connection-1", [{ name: "search_conversations", description: "Search conversations" }]);
    await dispatcher.dispatch({ setupComplete: {} }, "connection-1");

    sinon.assert.calledOnceWithExactly(emit, { connectionId: "connection-1", data: { type: "session.created" } });
    expect(workingContextRegistry.snapshot("connection-1")).to.deep.equal({
      conversationId: "conversation-1",
      state: "known",
      messageIds: [],
    });

    await dispatcher.dispatch({
      toolCall: {
        functionCalls: [{ id: "call-1", name: "search_conversations", args: { query: "older context" } }],
      },
    }, "connection-1");

    sinon.assert.calledOnceWithExactly(execute, {
      toolName: "search_conversations",
      toolArguments: { query: "older context" },
      providerToolCallId: "call-1",
      context: {
        userId: "user-1",
        conversation: {
          id: "conversation-1",
          workingContext: { messageIds: [] },
        },
      },
    });
    sinon.assert.calledOnce(sendMessage);
  });
});
