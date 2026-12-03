import { expect } from 'chai';
import sinon from 'sinon';
import type { Assistant } from '../../../domain/models/assistants/Assistant.js';
import type AssistantRepository from '../../../domain/ports/repositories/assistants/AssistantRepository.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import type { AssistantService } from '../../../domain/services/assistants/AssistantService.js';
import { AssistantServiceImpl } from '../../../domain/services/assistants/AssistantServiceImpl.js';
import { AssistantRepositoryImpl } from '../../../infrastructure/persistence/repositories/assistants/AssistantRepositoryImpl.js';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';
import { AssistantAppServiceImpl } from './AssistantAppServiceImpl.js';

const assistant: Assistant = {
  id: 'assistant-1',
  name: 'Assistant',
  description: '',
  model: 'model',
  instructions: 'Be helpful',
  createdAt: '2026-08-19T00:00:00.000Z',
  createdBy: 'user-1',
  tools: [],
};

describe('AssistantAppServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let domainService: sinon.SinonStubbedInstance<AssistantService>;
  let repository: sinon.SinonStubbedInstance<AssistantRepository>;
  let service: AssistantAppServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    const logger = sandbox.createStubInstance(WinstonLoggerService) as sinon.SinonStubbedInstance<LoggerService>;
    domainService = sandbox.createStubInstance(AssistantServiceImpl);
    repository = sandbox.createStubInstance(AssistantRepositoryImpl);
    service = new AssistantAppServiceImpl(logger, domainService, repository);
  });

  afterEach(() => sandbox.restore());

  it('creates and saves an Assistant with the authenticated owner', async () => {
    domainService.createAssistant.resolves(assistant);
    repository.saveAssistant.resolves(assistant);

    expect(await service.createAssistant('Assistant', '', 'model', 'Be helpful', 'user-1'))
      .to.equal(assistant);
    sinon.assert.calledOnceWithExactly(
      domainService.createAssistant,
      'Assistant',
      '',
      'model',
      'Be helpful',
      'user-1',
      undefined,
    );
  });

  it('lists and reads only through owner-scoped services', async () => {
    domainService.listAssistants.resolves([assistant]);
    domainService.getAssistantForUser.resolves(assistant);

    expect(await service.listAssistants('user-1')).to.deep.equal([assistant]);
    expect(await service.getAssistant('assistant-1', 'user-1')).to.equal(assistant);
    sinon.assert.calledOnceWithExactly(domainService.listAssistants, 'user-1');
    sinon.assert.calledOnceWithExactly(domainService.getAssistantForUser, 'assistant-1', 'user-1');
  });

  it('conceals another users Assistant as not found', async () => {
    domainService.getAssistantForUser.resolves(null);
    domainService.deleteAssistant.resolves(false);

    expect((await captureFailure(service.getAssistant('assistant-1', 'user-2'))).message)
      .to.equal('Assistant not found');
    expect((await captureFailure(service.updateAssistant('assistant-1', 'user-2', { name: 'Nope' }))).message)
      .to.equal('Assistant not found');
    expect((await captureFailure(service.deleteAssistant('assistant-1', 'user-2'))).message)
      .to.equal('Assistant not found');
  });

  it('deletes only through the owner-scoped domain operation', async () => {
    domainService.deleteAssistant.resolves(true);

    await service.deleteAssistant('assistant-1', 'user-1');

    sinon.assert.calledOnceWithExactly(domainService.deleteAssistant, 'assistant-1', 'user-1');
  });

  it('preserves ownership while updating', async () => {
    domainService.getAssistantForUser.resolves(assistant);
    repository.saveAssistant.callsFake(async (value) => value);

    const updated = await service.updateAssistant('assistant-1', 'user-1', { name: 'Updated' });
    expect(updated.createdBy).to.equal('user-1');
    expect(updated.name).to.equal('Updated');
  });
});

async function captureFailure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
    throw new Error('Expected operation to fail');
  } catch (error) {
    return error as Error;
  }
}
