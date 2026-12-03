import { expect } from 'chai';
import sinon from 'sinon';
import { WinstonLoggerService } from '../../../infrastructure/services/logging/WinstonLoggerService.js';
import { AssistantRepositoryImpl } from '../../../infrastructure/persistence/repositories/assistants/AssistantRepositoryImpl.js';
import type { Assistant } from '../../models/assistants/Assistant.js';
import type AssistantRepository from '../../ports/repositories/assistants/AssistantRepository.js';
import type { LoggerService } from '../../ports/services/LoggerService.js';
import { AssistantServiceImpl } from './AssistantServiceImpl.js';

describe('AssistantServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let repository: sinon.SinonStubbedInstance<AssistantRepository>;
  let service: AssistantServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    logger = sandbox.createStubInstance(WinstonLoggerService);
    repository = sandbox.createStubInstance(AssistantRepositoryImpl);
    service = new AssistantServiceImpl(logger, repository);
  });

  afterEach(() => sandbox.restore());

  it('creates an owned Assistant without publication state', async () => {
    const assistant = await service.createAssistant(
      'Researcher',
      'Careful research',
      'model',
      '  Be precise.  ',
      'user-1',
      [{ name: 'search' }],
      'instructions-1',
    );

    expect(assistant.createdBy).to.equal('user-1');
    expect(assistant.instructions).to.equal('Be precise.');
    expect(assistant).not.to.have.property('visibility');
  });

  it('rejects blank instructions', async () => {
    const failure = await captureFailure(
      service.createAssistant('Name', 'Desc', 'model', '   ', 'user-1'),
    );
    expect(failure.message).to.equal('Assistant instructions are required');
  });

  it('delegates owner-scoped reads and lists', async () => {
    const assistant = {
      id: 'assistant-1',
      name: 'A',
      description: 'B',
      model: 'C',
      instructions: 'D',
      createdAt: 'now',
      createdBy: 'user-1',
    } satisfies Assistant;
    repository.getAssistantForUser.resolves(assistant);
    repository.listAssistantsForUser.resolves([assistant]);

    expect(await service.getAssistantForUser('assistant-1', 'user-1')).to.equal(assistant);
    expect(await service.listAssistants('user-1')).to.deep.equal([assistant]);
    sinon.assert.calledOnceWithExactly(repository.getAssistantForUser, 'assistant-1', 'user-1');
    sinon.assert.calledOnceWithExactly(repository.listAssistantsForUser, 'user-1');
  });

  it('delegates deletion with the asserted owner', async () => {
    repository.deleteAssistant.resolves(true);

    expect(await service.deleteAssistant('assistant-1', 'user-1')).to.equal(true);
    sinon.assert.calledOnceWithExactly(repository.deleteAssistant, 'assistant-1', 'user-1');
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
