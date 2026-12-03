import { expect } from "chai";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import sinon from "sinon";
import { MessageAppServiceImpl } from "../../../../../application/services/messages/MessageAppServiceImpl.js";
import { ConversationServiceImpl } from "../../../../../domain/services/conversations/ConversationServiceImpl.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { MessagesController } from "./MessagesController.js";
import { AppError } from '../../../../../../shared/types/errorTypes.js';

describe("MessagesController", () => {
  let sandbox: sinon.SinonSandbox;
  let messageAppService: sinon.SinonStubbedInstance<MessageAppServiceImpl>;
  let conversationService: sinon.SinonStubbedInstance<ConversationServiceImpl>;
  let controller: MessagesController;
  let request: MockRequest<any>;
  let response: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    messageAppService = sandbox.createStubInstance(MessageAppServiceImpl);
    conversationService = sandbox.createStubInstance(ConversationServiceImpl);
    controller = new MessagesController(
      messageAppService,
      conversationService,
      sandbox.createStubInstance(WinstonLoggerService),
    );
    request = nodeMocksHttp.createRequest({
      method: "POST",
      params: { conversationId: "conversation-1" },
      userId: "user-1",
      body: { content: [{ type: "audio", url: "data:audio/wav;base64,AA==" }] },
    });
    response = nodeMocksHttp.createResponse();
  });

  afterEach(() => sandbox.restore());

  it('preserves the managed-child conflict response from the message application boundary', async () => {
    conversationService.getConversationById.resolves({ id: 'conversation-1', userId: 'user-1', title: 'Child', model: 'model', purpose: 'subagent' });
    messageAppService.saveMessage.rejects(new AppError(409, 'Use Subagents API', { code: 'subagent_conversation_managed' }));
    await controller.addMessage(request, response);
    expect(response.statusCode).to.equal(409);
    expect(response._getJSONData()).to.include({ code: 'subagent_conversation_managed' });
  });

  it("stores client-submitted content as a user message", async () => {
    conversationService.getConversationById.resolves({
      id: "conversation-1",
      userId: "user-1",
    } as any);
    messageAppService.saveMessage.resolves({} as any);

    await controller.addMessage(request as any, response as any);

    expect(response.statusCode).to.equal(200);
    sinon.assert.calledOnceWithExactly(messageAppService.saveMessage, {
      role: "user",
      content: [{ type: "audio", url: "data:audio/wav;base64,AA==" }],
      conversationId: "conversation-1",
    }, "user-1");
  });

  it("rejects writes to another user's conversation", async () => {
    conversationService.getConversationById.resolves({
      id: "conversation-1",
      userId: "user-2",
    } as any);

    await controller.addMessage(request as any, response as any);

    expect(response.statusCode).to.equal(403);
    sinon.assert.notCalled(messageAppService.saveMessage);
  });

  it("returns not found without attempting persistence", async () => {
    conversationService.getConversationById.resolves(undefined);

    await controller.addMessage(request as any, response as any);

    expect(response.statusCode).to.equal(404);
    sinon.assert.notCalled(messageAppService.saveMessage);
  });
});
