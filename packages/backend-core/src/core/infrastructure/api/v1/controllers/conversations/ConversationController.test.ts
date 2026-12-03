import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp, { MockRequest, MockResponse } from 'node-mocks-http';
import { ConversationController } from './ConversationController.js';
import { ConversationAppService } from '../../../../../application/services/conversations/ConversationAppService.js';
import { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import { UserEventStore } from '../../../../../domain/ports/repositories/users/UserEventStore.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { MetricsService } from '../../../../../domain/ports/metrics/MetricsService.js';
import { ConversationRecallPreferenceAppService } from '../../../../../application/services/conversation-recall/ConversationRecallPreferenceAppService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

describe('ConversationController', () => {
  let sandbox: sinon.SinonSandbox;
  let conversationAppService: sinon.SinonStubbedInstance<ConversationAppService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let userEventStore: sinon.SinonStubbedInstance<UserEventStore>;
  let metricsService: sinon.SinonStubbedInstance<MetricsService>;
  let conversationRecallPreferences: sinon.SinonStubbedInstance<ConversationRecallPreferenceAppService>;
  let controller: ConversationController;
  let req: MockRequest<any> & Partial<AuthenticatedRequest>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    conversationAppService = {
      createConversation: sandbox.stub(),
      deleteConversation: sandbox.stub(),
      getConversationsByUserId: sandbox.stub(),
      getConversationById: sandbox.stub(),
      markConversationRead: sandbox.stub(),
      updateConversation: sandbox.stub(),
      updateConversationModel: sandbox.stub(),
      getConversation: sandbox.stub(),
      clearConversationContext: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<ConversationAppService>;
    loggerService = sandbox.createStubInstance(WinstonLoggerService) as unknown as sinon.SinonStubbedInstance<LoggerService>;
    userEventStore = {
      append: sandbox.stub(),
      getLatestSequence: sandbox.stub().resolves(0),
      listAfter: sandbox.stub(),
      listPending: sandbox.stub(),
      markDelivered: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserEventStore>;
    metricsService = {
      incrementRouteRequest: sandbox.stub(),
      incrementModelRequest: sandbox.stub(),
      recordRequestDuration: sandbox.stub(),
      incrementError: sandbox.stub(),
      incrementActiveRequests: sandbox.stub(),
      decrementActiveRequests: sandbox.stub(),
      recordRequestSize: sandbox.stub(),
      recordResponseSize: sandbox.stub(),
      incrementCounter: sandbox.stub(),
      recordHistogram: sandbox.stub(),
      addUpDownCounter: sandbox.stub(),
      setGauge: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<MetricsService>;
    conversationRecallPreferences = {
      get: sandbox.stub(),
      update: sandbox.stub(),
      isEnabled: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<ConversationRecallPreferenceAppService>;

    controller = new ConversationController(conversationAppService, userEventStore, metricsService, loggerService, conversationRecallPreferences);

    req = nodeMocksHttp.createRequest() as MockRequest<any> & Partial<AuthenticatedRequest>;
    res = nodeMocksHttp.createResponse() as MockResponse<any>;

    sinon.stub(res, 'status').callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, 'json').callsFake(function (payload) {
      (res as any)._json = payload;
      return res;
    });
    sinon.stub(res, 'send').callsFake(function (payload) {
      (res as any)._send = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('gets and updates the authenticated conversation recall preference', async () => {
    req.userId = 'user-1';
    conversationRecallPreferences.get.resolves({ enabled: true, available: true });

    await controller.getConversationRecallPreference(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(200);
    expect((res as any)._json).to.deep.equal({ enabled: true, available: true });
    sinon.assert.calledOnceWithExactly(conversationRecallPreferences.get, 'user-1');

    res = nodeMocksHttp.createResponse() as MockResponse<any>;
    sinon.stub(res, 'status').callsFake(function (code) { res.statusCode = code; return res; });
    sinon.stub(res, 'json').callsFake(function (payload) { (res as any)._json = payload; return res; });
    req.body = { enabled: false };
    conversationRecallPreferences.update.resolves({ enabled: false, available: true });

    await controller.updateConversationRecallPreference(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(200);
    expect((res as any)._json).to.deep.equal({ enabled: false, available: true });
    sinon.assert.calledOnceWithExactly(conversationRecallPreferences.update, 'user-1', false);
  });

  it('rejects unauthenticated or invalid conversation recall preference updates', async () => {
    req.body = { enabled: 'yes' };
    await controller.updateConversationRecallPreference(req as AuthenticatedRequest, res as any);
    expect(res.statusCode).to.equal(401);

    req.userId = 'user-1';
    await controller.updateConversationRecallPreference(req as AuthenticatedRequest, res as any);
    expect(res.statusCode).to.equal(400);
    sinon.assert.notCalled(conversationRecallPreferences.update);
  });

  it('returns 401 from getConversationById when the request is unauthenticated', async () => {
    req.params = { conversationId: 'conversation-1' };

    await controller.getConversationById(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(401);
    expect((res as any)._json).to.deep.equal({ error: 'Unauthorized: Missing userId' });
  });

  it('returns 404 from getConversationById when the conversation is not owned by the user', async () => {
    req.userId = 'user-1';
    req.params = { conversationId: 'conversation-1' };
    conversationAppService.getConversation.resolves(null);

    await controller.getConversationById(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(404);
    expect((res as any)._json).to.deep.equal({ error: 'Conversation not found' });
    sinon.assert.notCalled(conversationAppService.getConversationById);
  });

  it('returns the conversation from getConversationById when the user participates', async () => {
    req.userId = 'user-1';
    req.params = { conversationId: 'conversation-1' };
    conversationAppService.getConversation.resolves({ id: 'conversation-1', userId: 'user-1' } as any);
    conversationAppService.getConversationById.resolves({
      id: 'conversation-1',
      userId: 'user-1',
      title: 'Thread',
      model: 'gpt-5.4',
      hasUnread: true,
    } as any);

    await controller.getConversationById(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(200);
    expect((res as any)._send).to.deep.include({ id: 'conversation-1', hasUnread: true });
    sinon.assert.calledOnceWithExactly(conversationAppService.getConversationById, 'conversation-1', 'user-1');
  });

  it('returns an enriched filtered conversation list when source filters match a conversation', async () => {
    req.userId = 'user-1';
    req.query = { source: 'discord', sourceConversationId: 'discord-thread-1' };
    conversationAppService.getConversation.resolves({ id: 'conversation-1', userId: 'user-1' } as any);
    conversationAppService.getConversationById.resolves({
      id: 'conversation-1',
      userId: 'user-1',
      title: 'Discord Thread',
      model: 'gpt-5.4',
      hasUnread: true,
    } as any);

    await controller.getConversationsByUser(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(200);
    expect((res as any)._json.continuation).to.deep.equal({
      userEvents: {
        cursor: 0,
      },
    });
    expect((res as any)._json.conversations).to.have.length(1);
    expect((res as any)._json.conversations[0]).to.deep.include({ id: 'conversation-1', hasUnread: true });
    sinon.assert.calledOnceWithExactly(conversationAppService.getConversationById, 'conversation-1', 'user-1');
  });

  it('returns 401 from markConversationRead when the request is unauthenticated', async () => {
    req.params = { conversationId: 'conversation-1' };

    await controller.markConversationRead(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(401);
    expect((res as any)._json).to.deep.equal({ error: 'Unauthorized: Missing userId' });
  });

  it('returns 404 from markConversationRead when the conversation is not accessible', async () => {
    req.userId = 'user-1';
    req.params = { conversationId: 'conversation-1' };
    conversationAppService.markConversationRead.resolves(null);

    await controller.markConversationRead(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(404);
    expect((res as any)._json).to.deep.equal({ error: 'Conversation not found' });
  });

  it('returns 400 from markConversationRead when the payload is invalid', async () => {
    req.userId = 'user-1';
    req.params = { conversationId: 'conversation-1' };
    req.body = { readThroughSequence: -1 };

    await controller.markConversationRead(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(400);
    sinon.assert.notCalled(conversationAppService.markConversationRead);
  });

  it('returns the advanced read cursor from markConversationRead when authorized', async () => {
    req.userId = 'user-1';
    req.params = { conversationId: 'conversation-1' };
    req.body = { readThroughSequence: 5 };
    conversationAppService.markConversationRead.resolves({
      conversationId: 'conversation-1',
      lastReadMessageSequence: 5,
    });

    await controller.markConversationRead(req as AuthenticatedRequest, res as any);

    expect(res.statusCode).to.equal(200);
    expect((res as any)._json).to.deep.equal({
      conversationId: 'conversation-1',
      lastReadMessageSequence: 5,
    });
    sinon.assert.calledOnceWithExactly(conversationAppService.markConversationRead, 'conversation-1', 'user-1', 5);
  });

  it('passes the client mutation id header through on createConversation', async () => {
    req.userId = 'user-1';
    req.body = { title: 'Thread', model: 'gpt-5.4' };
    req.headers = { 'client-mutation-id': '7e502323-9c2e-48d8-bd7a-bde77ce67127' } as any;
    conversationAppService.createConversation.resolves({ id: 'conversation-1' } as any);

    await controller.createConversation(req as AuthenticatedRequest, res as any);

    sinon.assert.calledOnceWithExactly(
      conversationAppService.createConversation,
      {
        title: 'Thread',
        model: 'gpt-5.4',
        userId: 'user-1',
      },
      '7e502323-9c2e-48d8-bd7a-bde77ce67127',
      {
        sourceServiceUserId: undefined,
        sourceExternalProvider: undefined,
      },
    );
  });

  it('forwards Assistant authorization failures to the shared error middleware', async () => {
    req.userId = 'user-2';
    req.body = {
      assistantId: 'private-assistant',
      title: 'Unauthorized thread',
      model: 'gpt-5.4',
    };
    const failure = new AppError(403, 'You do not have access to this Assistant');
    conversationAppService.createConversation.rejects(failure);
    const next = sandbox.spy();

    await controller.createConversation(req as AuthenticatedRequest, res as any, next);

    sinon.assert.calledOnceWithExactly(next, failure);
    expect(res._isEndCalled()).to.equal(false);
  });

  it('forwards a validated delegation-only update and rejects model-controlled policy fields', async () => {
    req.userId = 'owner';
    req.params = { conversationId: 'conversation' };
    req.body = { delegation: { enabled: false } };
    await controller.updateConversation(req as AuthenticatedRequest, res);
    sinon.assert.calledOnceWithExactly(conversationAppService.updateConversation, 'conversation', undefined, undefined, undefined, 'owner', { enabled: false });
    const rejected = nodeMocksHttp.createResponse();
    req.body = { delegation: { enabled: true, maxConcurrent: 999 } };
    await controller.updateConversation(req as AuthenticatedRequest, rejected);
    expect(rejected.statusCode).to.equal(400);
    sinon.assert.calledOnce(conversationAppService.updateConversation);
  });

  it('forwards an explicit null delegation override without treating it as omission', async () => {
    req.userId = 'owner';
    req.params = { conversationId: 'conversation' };
    req.body = { delegation: null };

    await controller.updateConversation(req as AuthenticatedRequest, res);

    expect(res.statusCode).to.equal(200);
    sinon.assert.calledOnceWithExactly(conversationAppService.updateConversation,
      'conversation', undefined, undefined, undefined, 'owner', null);
  });

  it('preserves the managed-child conflict response on mutation endpoints', async () => {
    req.userId = 'owner';
    req.params = { conversationId: 'child' };
    req.body = { title: 'Changed' };
    conversationAppService.updateConversation.rejects(new AppError(409, 'Use Subagents API', { code: 'subagent_conversation_managed' }));
    await controller.updateConversation(req as AuthenticatedRequest, res);
    expect(res.statusCode).to.equal(409);
    expect((res.json as sinon.SinonStub).firstCall.args[0]).to.include({ code: 'subagent_conversation_managed' });
  });
});
