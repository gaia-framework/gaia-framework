import { expect } from 'chai';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import type { Prompt } from '../../../../../domain/models/prompts/Prompt.js';
import type { PromptsAppService } from '../../../../../application/services/prompts/PromptsAppService.js';
import { PromptsAppServiceImpl } from '../../../../../application/services/prompts/PromptsAppServiceImpl.js';
import { PromptsController } from './PromptsController.js';

const promptId = '9d89bd89-6eb8-4a7b-89ee-992de66ebf50';

const prompt: Prompt = {
  id: promptId,
  userId: 'user-1',
  name: 'Prompt',
  content: [],
  createdAt: 'now',
  updatedAt: 'now',
};

describe('PromptsController', () => {
  let sandbox: sinon.SinonSandbox;
  let appService: sinon.SinonStubbedInstance<PromptsAppService>;
  let controller: PromptsController;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    appService = sandbox.createStubInstance(PromptsAppServiceImpl);
    controller = new PromptsController(appService);
  });

  afterEach(() => sandbox.restore());

  it('rejects stale create and update payloads containing visibility', async () => {
    const createResponse = nodeMocksHttp.createResponse();
    await controller.createPrompt(nodeMocksHttp.createRequest({
      userId: 'user-1',
      body: { name: 'Prompt', content: [], visibility: 'public' },
    }) as never, createResponse);
    expect(createResponse.statusCode).to.equal(400);

    const updateResponse = nodeMocksHttp.createResponse();
    await controller.updatePrompt(nodeMocksHttp.createRequest({
      userId: 'user-1',
      params: { id: promptId },
      body: { visibility: 'private' },
    }) as never, updateResponse);
    expect(updateResponse.statusCode).to.equal(400);
    sinon.assert.notCalled(appService.createPrompt);
    sinon.assert.notCalled(appService.updatePrompt);
  });

  it('injects ownership and returns no visibility field', async () => {
    appService.createPrompt.resolves(prompt);
    const response = nodeMocksHttp.createResponse();

    await controller.createPrompt(nodeMocksHttp.createRequest({
      userId: 'user-1',
      body: { name: 'Prompt', content: [] },
    }) as never, response);

    sinon.assert.calledOnceWithExactly(appService.createPrompt, {
      name: 'Prompt',
      content: [],
      userId: 'user-1',
    });
    expect(response._getJSONData().prompt).not.to.have.property('visibility');
  });

  it('uses owner-scoped read, update, and delete operations', async () => {
    appService.getPromptById.resolves(undefined);
    appService.updatePrompt.resolves(null);
    appService.deletePrompt.resolves(false);

    const getResponse = nodeMocksHttp.createResponse();
    await controller.getPromptById(nodeMocksHttp.createRequest({
      userId: 'user-2',
      params: { id: promptId },
    }) as never, getResponse);
    expect(getResponse.statusCode).to.equal(404);
    sinon.assert.calledOnceWithExactly(appService.getPromptById, promptId, 'user-2');

    await controller.updatePrompt(nodeMocksHttp.createRequest({
      userId: 'user-2',
      params: { id: promptId },
      body: { name: 'Updated' },
    }) as never, nodeMocksHttp.createResponse());
    sinon.assert.calledOnceWithExactly(appService.updatePrompt, promptId, 'user-2', { name: 'Updated' });

    await controller.deletePrompt(nodeMocksHttp.createRequest({
      userId: 'user-2',
      params: { id: promptId },
    }) as never, nodeMocksHttp.createResponse());
    sinon.assert.calledOnceWithExactly(appService.deletePrompt, promptId, 'user-2');
  });

  it('rejects malformed prompt ids before persistence', async () => {
    const response = nodeMocksHttp.createResponse();

    await controller.getPromptById(nodeMocksHttp.createRequest({
      userId: 'user-1',
      params: { id: 'public' },
    }) as never, response);

    expect(response.statusCode).to.equal(400);
    sinon.assert.notCalled(appService.getPromptById);
  });
});
