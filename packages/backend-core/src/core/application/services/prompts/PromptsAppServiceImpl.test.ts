import { expect } from 'chai';
import sinon from 'sinon';
import type { Prompt } from '../../../domain/models/prompts/Prompt.js';
import type { PromptsRepository } from '../../../domain/ports/repositories/prompts/PromptsRepository.js';
import { PromptRepositoryImpl } from '../../../infrastructure/persistence/repositories/prompts/PromptRepositoryImpl.js';
import { PromptsAppServiceImpl } from './PromptsAppServiceImpl.js';

const prompt: Prompt = {
  id: 'prompt-1',
  userId: 'user-1',
  name: 'Greeting',
  description: 'A greeting',
  content: [
    { type: 'text', text: 'Hello ' },
    { type: 'input_variable', name: 'name' },
  ],
  createdAt: '2026-08-19T00:00:00.000Z',
  updatedAt: '2026-08-19T00:00:00.000Z',
};

describe('PromptsAppServiceImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<PromptsRepository>;
  let service: PromptsAppServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance(PromptRepositoryImpl);
    service = new PromptsAppServiceImpl(repository);
  });

  afterEach(() => sandbox.restore());

  it('uses owner-scoped repository operations', async () => {
    repository.getByIdForUser.resolves(prompt);
    repository.getByUser.resolves([prompt]);
    repository.updateForUser.resolves({ ...prompt, name: 'Updated' });
    repository.deleteForUser.resolves(true);

    expect(await service.getPromptById('prompt-1', 'user-1')).to.equal(prompt);
    expect(await service.getUserPrompts('user-1')).to.deep.equal([prompt]);
    expect((await service.updatePrompt('prompt-1', 'user-1', { name: 'Updated' }))?.name)
      .to.equal('Updated');
    expect(await service.deletePrompt('prompt-1', 'user-1')).to.equal(true);

    sinon.assert.calledOnceWithExactly(repository.getByIdForUser, 'prompt-1', 'user-1');
    sinon.assert.calledOnceWithExactly(repository.getByUser, 'user-1', undefined, undefined);
    sinon.assert.calledOnceWithExactly(
      repository.updateForUser,
      'prompt-1',
      'user-1',
      { name: 'Updated' },
    );
    sinon.assert.calledOnceWithExactly(repository.deleteForUser, 'prompt-1', 'user-1');
  });

  it('renders only a Prompt owned by the requesting user', async () => {
    repository.getByIdForUser.withArgs('prompt-1', 'user-1').resolves(prompt);
    repository.getByIdForUser.withArgs('prompt-1', 'user-2').resolves(undefined);

    expect(await service.generatePromptText('prompt-1', 'user-1', { name: 'GAIA' }))
      .to.equal('Hello GAIA');
    expect((await captureFailure(
      service.generatePromptText('prompt-1', 'user-2', { name: 'GAIA' }),
    )).message).to.equal('Prompt with id prompt-1 not found');
  });

  it('requires every declared variable', async () => {
    repository.getByIdForUser.resolves(prompt);

    expect((await captureFailure(service.generatePromptText('prompt-1', 'user-1', {}))).message)
      .to.contain('Missing required variables');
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
