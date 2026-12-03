import { expect } from "chai";
import sinon from "sinon";
import { MessageAppServiceImpl } from "./MessageAppServiceImpl.js";
import { MessageServiceImpl } from "../../../domain/services/messages/MessageServiceImpl.js";
import { ConversationServiceImpl } from '../../../domain/services/conversations/ConversationServiceImpl.js';
import { MessageRepositoryImpl } from '../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js';
import { DefaultContentMediaService } from '../media/DefaultContentMediaService.js';
import { ConversationContextServiceImpl } from '../../../domain/services/chat/ConversationContextServiceImpl.js';

describe("MessageAppServiceImpl", () => {
  it("stores stable media, saves canonically, invalidates context, and resolves delivery media", async () => {
    const messageService = sinon.createStubInstance(MessageServiceImpl);
    const stableContent = [{ type: "image" as const, mediaId: "media-1" }];
    messageService.saveMessage.callsFake(async (message) => ({ ...message, id: "message-1" }));
    const contentMediaService = {
      storeContentMedia: sinon.stub().resolves(stableContent),
      resolveContentMedia: sinon.stub().resolves([{
        type: "image",
        mediaId: "media-1",
        url: "https://signed.example/image",
        urlExpiresAt: "2026-08-09T13:00:00.000Z",
      }]),
    };
    const conversationContextService = { invalidate: sinon.stub().resolves() };
    const conversations = sinon.createStubInstance(ConversationServiceImpl);
    conversations.getConversationById.resolves({ id: 'conversation-1', userId: 'user-1', title: 'Chat', model: 'model' });
    const service = new MessageAppServiceImpl(
      messageService,
      contentMediaService as any,
      conversationContextService as any,
      conversations,
      sinon.createStubInstance(MessageRepositoryImpl),
    );

    const saved = await service.saveMessage({
      id: "message-input-1",
      role: "user",
      conversationId: "conversation-1",
      content: [{ type: "image", url: "data:image/png;base64,aGVsbG8=" }],
    }, "user-1");

    sinon.assert.calledOnceWithMatch(contentMediaService.storeContentMedia, sinon.match.array, {
      userId: "user-1",
      conversationId: "conversation-1",
      messageId: "message-input-1",
      scope: "messages",
    });
    expect(messageService.saveMessage.firstCall.args[0].id).to.equal("message-input-1");
    expect(messageService.saveMessage.firstCall.args[0].content).to.equal(stableContent);
    sinon.assert.calledWithExactly(conversationContextService.invalidate, "user-1", "conversation-1");
    expect(saved.content).to.deep.equal([{
      type: "image",
      mediaId: "media-1",
      url: "https://signed.example/image",
      urlExpiresAt: "2026-08-09T13:00:00.000Z",
    }]);
  });

  it('rejects child message mutations before media upload or canonical writes, including a spoofed update Conversation ID', async () => {
    const messages = sinon.createStubInstance(MessageRepositoryImpl);
    const conversations = sinon.createStubInstance(ConversationServiceImpl);
    const media = sinon.createStubInstance(DefaultContentMediaService);
    const context = sinon.createStubInstance(ConversationContextServiceImpl);
    const messageService = sinon.createStubInstance(MessageServiceImpl);
    conversations.getConversationById.resolves({ id: 'child', userId: 'owner', title: 'Child', model: 'model', purpose: 'subagent' });
    messages.getMessage.resolves({ id: 'message', conversationId: 'child', role: 'user', content: [{ type: 'text', text: 'Original' }] });
    const service = new MessageAppServiceImpl(messageService, media, context, conversations, messages);
    const actions = [
      () => service.saveMessage({ conversationId: 'child', role: 'user', content: [] }, 'owner'),
      () => service.updateMessageContent('message', [], 'owner', 'ordinary-conversation'),
      () => service.deleteMessagesByConversationId('child'),
    ];
    for (const action of actions) {
      let caught: unknown;
      try { await action(); } catch (error) { caught = error; }
      expect(caught).to.have.property('statusCode', 409);
    }
    sinon.assert.notCalled(media.storeContentMedia);
    sinon.assert.notCalled(messageService.saveMessage);
    sinon.assert.notCalled(messageService.updateMessageContent);
    sinon.assert.notCalled(messageService.deleteMessagesByConversationId);
  });
});
