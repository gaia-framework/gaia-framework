import { expect } from "chai";
import sinon from "sinon";
import { ConversationContextServiceImpl } from "./ConversationContextServiceImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { MessageServiceImpl } from "../messages/MessageServiceImpl.js";
import { InMemoryConversationContextCache } from "../../../infrastructure/cache/InMemoryConversationContextCache.js";

describe("ConversationContextServiceImpl", () => {
  it("recalls only the previous user video when its message falls out of the chat window", async () => {
    const messages = sinon.createStubInstance(MessageServiceImpl);
    const cache = sinon.createStubInstance(InMemoryConversationContextCache);
    const recent = [{ role: 'assistant' as const, sequence: 8, content: [{ type: 'text' as const, text: 'Recent finding' }] }];
    const video = { type: 'video' as const, mediaId: 'clip' };
    cache.get.resolves(recent);
    messages.getMessages.resolves([{ role: 'user', sequence: 1, content: [{ type: 'text', text: 'Old instruction' }, video] }]);
    const service = new ConversationContextServiceImpl(sinon.createStubInstance(WinstonLoggerService), messages, cache);

    expect(await service.getRecentMessages('owner', 'chat')).to.deep.equal([
      { role: 'user', sequence: 1, content: [video] }, ...recent,
    ]);
    sinon.assert.calledWithExactly(messages.getMessages, 'chat', {
      earlierRecording: { type: 'video', userId: 'owner' }, beforeSequence: 8, limit: 1,
    });
    expect(await service.getRecentMessages('owner', 'chat', undefined, false)).to.deep.equal(recent);
    sinon.assert.calledTwice(messages.getMessages);
  });

  it('recalls audio when a video is already visible and coalesces recordings from the same older turn', async () => {
    const messages = sinon.createStubInstance(MessageServiceImpl);
    const cache = sinon.createStubInstance(InMemoryConversationContextCache);
    const audio = { type: 'audio' as const, mediaId: 'recording' };
    const video = { type: 'video' as const, mediaId: 'clip' };
    const old = { role: 'user' as const, sequence: 4, content: [video, audio] };
    const recent = { role: 'user' as const, sequence: 9, content: [video] };
    messages.getMessages.resolves([old]);
    cache.get.resolves([recent]);
    const service = new ConversationContextServiceImpl(sinon.createStubInstance(WinstonLoggerService), messages, cache);

    expect(await service.getRecentMessages('owner', 'chat')).to.deep.equal([{ ...old, content: [audio] }, recent]);
    sinon.assert.calledOnceWithExactly(messages.getMessages, 'chat', {
      earlierRecording: { type: 'audio', userId: 'owner' }, beforeSequence: 9, limit: 1,
    });

    const text = { ...recent, content: [{ type: 'text' as const, text: 'What happens next?' }] };
    cache.get.resolves([text]);
    expect(await service.getRecentMessages('owner', 'chat')).to.deep.equal([old, text]);
  });

  it("returns cached canonical messages", async () => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const messages = sinon.createStubInstance(MessageServiceImpl);
    const cache = sinon.createStubInstance(InMemoryConversationContextCache);
    const expected = [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }];
    cache.get.resolves(expected);

    const service = new ConversationContextServiceImpl(logger, messages, cache);

    expect(await service.getRecentMessages("user-1", "conversation-1")).to.deep.equal(expected);
    sinon.assert.notCalled(messages.getMessages);
  });

  it("keeps the same five planning messages when a later spoken acknowledgment arrives", async () => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const messages = sinon.createStubInstance(MessageServiceImpl);
    const cache = sinon.createStubInstance(InMemoryConversationContextCache);
    const service = new ConversationContextServiceImpl(logger, messages, cache);
    const voice = { sessionId: 'room', kind: 'spoken' as const };
    const prior = [1, 2, 3, 4].map(sequence => ({ role: 'assistant' as const, sequence, content: [], voice }));
    const trigger = { role: 'user' as const, sequence: 5, voice, content: [] };
    const ack = { role: 'assistant' as const, sequence: 6, voice, content: [{ type: 'text' as const, text: 'Okay.' }] };
    messages.getMessages.resolves([...prior, trigger, ack]);
    expect(await service.getRecentMessages('user', 'room', trigger)).to.deep.equal([...prior, trigger]);
    const acknowledgments = Array.from({ length: 12 }, (_, index) => ({ ...ack, sequence: 6 + index }));
    const laterInput = { ...trigger, sequence: 7, content: [{ type: 'text' as const, text: 'Actually, change it.' }] };
    const conversation = [...prior, trigger, ...acknowledgments.map(item => item.sequence === 7 ? laterInput : item)];
    messages.getMessages.callsFake(async (_id, filters) => conversation
      .filter(message => message.sequence < (filters.beforeSequence ?? Infinity)).slice(-filters.limit));
    expect(await service.getRecentMessages('user', 'room', trigger)).to.deep.equal([...prior.slice(1), trigger, laterInput]);

    messages.getMessages.resolves([...prior, trigger, { ...ack, role: 'user' }]);
    expect((await service.getRecentMessages('user', 'room', trigger)).at(-1)?.sequence).to.equal(6);
  });

  it("loads stable messages on a cache miss", async () => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const messages = sinon.createStubInstance(MessageServiceImpl);
    const cache = sinon.createStubInstance(InMemoryConversationContextCache);
    const expected = [{ role: "assistant" as const, content: [{ type: "text" as const, text: "hello" }] }];
    cache.get.resolves(undefined);
    messages.getMessages.resolves(expected);

    const service = new ConversationContextServiceImpl(logger, messages, cache);

    expect(await service.getRecentMessages("user-1", "conversation-1")).to.deep.equal(expected);
    sinon.assert.calledWithExactly(messages.getMessages, "conversation-1", { limit: 5 });
    sinon.assert.calledWithExactly(cache.set, "user-1", "conversation-1", expected);
  });

  it("fails closed when canonical conversation history cannot be loaded", async () => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const messages = sinon.createStubInstance(MessageServiceImpl);
    const cache = sinon.createStubInstance(InMemoryConversationContextCache);
    const failure = new Error("database unavailable");
    cache.get.resolves(undefined);
    messages.getMessages.rejects(failure);

    const service = new ConversationContextServiceImpl(logger, messages, cache);

    let caught: unknown;
    try {
      await service.getRecentMessages("user-1", "conversation-1");
    } catch (error) {
      caught = error;
    }

    expect(caught).to.equal(failure);
    sinon.assert.calledWithExactly(logger.error, "Failed to load canonical conversation context");
    sinon.assert.notCalled(cache.set);
  });

  it("invalidates cached context after a canonical write", async () => {
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const messages = sinon.createStubInstance(MessageServiceImpl);
    const cache = sinon.createStubInstance(InMemoryConversationContextCache);
    const service = new ConversationContextServiceImpl(logger, messages, cache);

    await service.invalidate("user-1", "conversation-1");

    sinon.assert.calledWithExactly(cache.clear, "user-1", "conversation-1");
  });
});
