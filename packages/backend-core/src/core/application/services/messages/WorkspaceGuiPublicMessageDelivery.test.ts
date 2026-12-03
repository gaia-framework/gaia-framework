import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp from 'node-mocks-http';
import type { Message, ToolInvocationContentItem } from '../../../domain/models/messages/Message.js';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { MessageAppServiceImpl } from './MessageAppServiceImpl.js';
import { MessagesController } from '../../../infrastructure/api/v1/controllers/messages/MessagesController.js';

function retainedMessage(): Message {
  return { id: 'message', conversationId: 'conversation', role: 'assistant', sequence: 7,
    content: [{ type: 'tool_invocation', toolId: 'workspace', toolInvocationId: 'invocation',
      contentItemId: 'content', functionName: 'workspace_gui_get_vnc_password', status: 'completed',
      displayArguments: { value: { workspaceId: 'workspace' } },
      displayResult: { value: { text: 'legacy-private', image: { type: 'image', mediaId: 'private-image' } },
        redactions: [{ path: 'legacy-private', reason: 'legacy-private' }] } }] };
}

function makeService(message: Message) {
  const persistence = {
    getMessages: sinon.stub().resolves([message]),
    saveMessage: sinon.stub().resolves(message),
    updateMessageContent: sinon.stub().resolves(message),
  };
  const media = {
    storeContentMedia: sinon.stub().callsFake(async content => content),
    resolveContentMedia: sinon.stub().callsFake(async content => {
      // This models the existing media resolver's delivery fallback: return its input unchanged.
      expect(JSON.stringify(content)).not.to.contain('legacy-private');
      expect(JSON.stringify(content)).not.to.contain('private-image');
      return content;
    }),
  };
  const context = { invalidate: sinon.stub().resolves() };
  const service = new MessageAppServiceImpl(
    persistence as unknown as ConstructorParameters<typeof MessageAppServiceImpl>[0],
    media as unknown as ConstructorParameters<typeof MessageAppServiceImpl>[1],
    context as unknown as ConstructorParameters<typeof MessageAppServiceImpl>[2],
    { getConversationById: sinon.stub().resolves({ id: message.conversationId, userId: 'owner' }) } as never,
    { getMessage: sinon.stub().resolves(message) } as never,
  );

  return { service, persistence, media, context };
}

function assertSafe(value: unknown, message: Message, before: string): void {
  expect(JSON.stringify(value)).to.contain('sensitive_tool_result_withheld');
  expect(JSON.stringify(value)).not.to.contain('legacy-private');
  expect(JSON.stringify(message)).to.equal(before);
}

describe('GUI display delivery through message owners', () => {
  it('projects stored GET message DTOs before media without rewriting storage', async () => {
    const message = retainedMessage();
    const before = JSON.stringify(message);
    const { service, persistence, media } = makeService(message);
    const result = await service.getMessages('conversation', { after: 2 });
    assertSafe(result, message, before);
    expect(result[0]).to.include({ id: message.id, sequence: message.sequence, role: message.role });
    sinon.assert.calledOnceWithExactly(persistence.getMessages, 'conversation', { after: 2 });
    sinon.assert.calledOnce(media.resolveContentMedia);
    sinon.assert.notCalled(persistence.saveMessage);
    sinon.assert.notCalled(persistence.updateMessageContent);
  });

  it('persists a saved message unchanged before projecting only the response', async () => {
    const message = retainedMessage();
    const before = JSON.stringify(message);
    const { service, persistence, media, context } = makeService(message);
    const result = await service.saveMessage(message, 'owner');
    assertSafe(result, message, before);
    expect(persistence.saveMessage.firstCall.args[0].content).to.equal(message.content);
    sinon.assert.callOrder(media.storeContentMedia, persistence.saveMessage, context.invalidate, media.resolveContentMedia);
  });

  it('keeps content updates private and projects only the returned DTO', async () => {
    const message = retainedMessage();
    const before = JSON.stringify(message);
    const { service, persistence, media } = makeService(message);
    const result = await service.updateMessageContent('message', message.content, 'owner', 'conversation');
    assertSafe(result, message, before);
    sinon.assert.calledOnceWithExactly(persistence.updateMessageContent, 'message', message.content);
    sinon.assert.callOrder(persistence.updateMessageContent, media.resolveContentMedia);
  });

  it('delivers safe JSON through the actual owner HTTP controller', async () => {
    const message = retainedMessage();
    const before = JSON.stringify(message);
    const { service } = makeService(message);
    const conversation = { getConversationById: sinon.stub().resolves({ id: 'conversation', userId: 'owner' }) };
    const logger = { info: sinon.stub(), error: sinon.stub() };
    const controller = new MessagesController(service,
      conversation as unknown as ConstructorParameters<typeof MessagesController>[1],
      logger as unknown as ConstructorParameters<typeof MessagesController>[2]);
    const request = nodeMocksHttp.createRequest({ params: { conversationId: 'conversation' }, userId: 'owner' });
    const response = nodeMocksHttp.createResponse();
    await controller.getMessages(request as AuthenticatedRequest, response);
    expect(response.statusCode).to.equal(200);
    assertSafe(response._getJSONData(), message, before);
  });

  it('preserves owner refusal before message reads or media resolution', async () => {
    const { service, persistence, media } = makeService(retainedMessage());
    const conversation = { getConversationById: sinon.stub().resolves({ id: 'conversation', userId: 'other-owner' }) };
    const logger = { info: sinon.stub(), error: sinon.stub() };
    const controller = new MessagesController(service,
      conversation as unknown as ConstructorParameters<typeof MessagesController>[1],
      logger as unknown as ConstructorParameters<typeof MessagesController>[2]);
    const request = nodeMocksHttp.createRequest({ params: { conversationId: 'conversation' }, userId: 'owner' });
    const response = nodeMocksHttp.createResponse();
    await controller.getMessages(request as AuthenticatedRequest, response);
    expect(response.statusCode).to.equal(403);
    sinon.assert.notCalled(persistence.getMessages);
    sinon.assert.notCalled(media.resolveContentMedia);
  });

  it('projects the known inline pending-approval preview contract before message delivery media', async () => {
    const message = retainedMessage();
    const item = message.content[0] as ToolInvocationContentItem;
    item.pendingApproval = { approvalRequestId: 'request', checkpointId: 'checkpoint', summary: 'ordinary', status: 'pending',
      createdAt: '2026-10-25T00:00:00.000Z', gatedToolCalls: [], completedToolCalls: [{ providerCallId: 'gui-call',
        toolName: 'workspace_gui_get_vnc_password', executionStatus: 'succeeded', outputPreview: 'legacy-private', errorPreview: 'legacy-private' }] };
    const before = JSON.stringify(message);
    const { service, persistence } = makeService(message);
    const result = await service.getMessages('conversation');
    assertSafe(result, message, before);
    const delivered = result[0].content[0] as ToolInvocationContentItem;
    expect(delivered.pendingApproval?.completedToolCalls?.[0]).not.to.have.property('errorPreview');
    expect(delivered.pendingApproval).to.include({ approvalRequestId: 'request', checkpointId: 'checkpoint', status: 'pending' });
    sinon.assert.notCalled(persistence.saveMessage);
  });
});
