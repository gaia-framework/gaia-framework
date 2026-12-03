import { expect } from 'chai';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import type { AssistantAppService } from '../../../../../application/services/assistants/AssistantAppService.js';
import { AssistantAppServiceImpl } from '../../../../../application/services/assistants/AssistantAppServiceImpl.js';
import type { Assistant } from '../../../../../domain/models/assistants/Assistant.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { AssistantsController } from './AssistantsController.js';

const assistantId = '0cd07d74-d00e-44b2-b5a8-144e0f9d0d85';

const assistant: Assistant = {
  id: assistantId,
  name: 'Assistant',
  description: '',
  model: 'model',
  instructions: 'Be helpful',
  createdAt: 'now',
  createdBy: 'user-1',
};

describe('AssistantsController', () => {
  let sandbox: sinon.SinonSandbox;
  let appService: sinon.SinonStubbedInstance<AssistantAppService>;
  let controller: AssistantsController;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    appService = sandbox.createStubInstance(AssistantAppServiceImpl);
    const logger = sandbox.createStubInstance(WinstonLoggerService) as sinon.SinonStubbedInstance<LoggerService>;
    controller = new AssistantsController(appService, logger);
  });

  afterEach(() => sandbox.restore());

  it('rejects stale create payloads containing visibility', async () => {
    const req = nodeMocksHttp.createRequest({
      userId: 'user-1',
      body: {
        name: 'Assistant',
        description: '',
        model: 'model',
        instructions: 'Be helpful',
        visibility: 'public',
      },
    });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.spy();

    await controller.createAssistant(req as never, res, next);

    expect(next.calledOnce).to.equal(true);
    expect(next.firstCall.args[0]).to.be.instanceOf(AppError);
    expect((next.firstCall.args[0] as AppError).statusCode).to.equal(400);
    sinon.assert.notCalled(appService.createAssistant);
  });

  it('passes authenticated ownership into create and list', async () => {
    appService.createAssistant.resolves(assistant);
    appService.listAssistants.resolves([assistant]);
    const createRequest = nodeMocksHttp.createRequest({
      userId: 'user-1',
      body: {
        name: 'Assistant',
        description: '',
        model: 'model',
        instructions: 'Be helpful',
      },
    });
    const createResponse = nodeMocksHttp.createResponse();
    const next = sandbox.spy();

    await controller.createAssistant(createRequest as never, createResponse, next);
    await controller.listAssistants(
      nodeMocksHttp.createRequest({ userId: 'user-1' }) as never,
      nodeMocksHttp.createResponse(),
      next,
    );

    sinon.assert.calledOnceWithExactly(
      appService.createAssistant,
      'Assistant',
      '',
      'model',
      'Be helpful',
      'user-1',
      [],
      undefined,
      undefined,
    );
    sinon.assert.calledOnceWithExactly(appService.listAssistants, 'user-1');
  });

  it('uses owner-scoped lookup so cross-user resources remain concealed', async () => {
    appService.getAssistant.rejects(new AppError(404, 'Assistant not found'));
    const next = sandbox.spy();

    await controller.getAssistant(
      nodeMocksHttp.createRequest({
        userId: 'user-2',
        params: { assistantId },
      }) as never,
      nodeMocksHttp.createResponse(),
      next,
    );

    sinon.assert.calledOnceWithExactly(appService.getAssistant, assistantId, 'user-2');
    expect((next.firstCall.args[0] as AppError).statusCode).to.equal(404);
  });

  it('rejects malformed assistant ids before persistence', async () => {
    const next = sandbox.spy();

    await controller.getAssistant(
      nodeMocksHttp.createRequest({
        userId: 'user-1',
        params: { assistantId: 'not-an-id' },
      }) as never,
      nodeMocksHttp.createResponse(),
      next,
    );

    expect((next.firstCall.args[0] as AppError).statusCode).to.equal(400);
    sinon.assert.notCalled(appService.getAssistant);
  });
});
