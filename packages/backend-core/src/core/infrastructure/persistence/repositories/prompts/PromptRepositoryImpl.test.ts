import { expect } from 'chai';
import sinon from 'sinon';
import type { Prompt } from '../../../../domain/models/prompts/Prompt.js';
import type { PromptsDao } from '../../dao/PromptsDao.js';
import { KnexPromptsDao } from '../../dao/knex/KnexPromptsDao.js';
import { PromptRepositoryImpl } from './PromptRepositoryImpl.js';

const prompt: Prompt = {
  id: 'prompt-1',
  userId: 'user-1',
  name: 'Prompt',
  content: [],
  createdAt: 'now',
  updatedAt: 'now',
};

describe('PromptRepositoryImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let dao: sinon.SinonStubbedInstance<PromptsDao>;
  let repository: PromptRepositoryImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    dao = sandbox.createStubInstance(KnexPromptsDao);
    repository = new PromptRepositoryImpl(dao);
  });

  afterEach(() => sandbox.restore());

  it('delegates every mutable operation with the owner ID', async () => {
    dao.getByIdForUser.resolves(prompt);
    dao.updateForUser.resolves(prompt);
    dao.deleteForUser.resolves(true);

    expect(await repository.getByIdForUser('prompt-1', 'user-1')).to.equal(prompt);
    expect(await repository.updateForUser('prompt-1', 'user-1', { name: 'Prompt' })).to.equal(prompt);
    expect(await repository.deleteForUser('prompt-1', 'user-1')).to.equal(true);
    sinon.assert.calledOnceWithExactly(dao.getByIdForUser, 'prompt-1', 'user-1');
    sinon.assert.calledOnceWithExactly(
      dao.updateForUser,
      'prompt-1',
      'user-1',
      { name: 'Prompt' },
    );
    sinon.assert.calledOnceWithExactly(dao.deleteForUser, 'prompt-1', 'user-1');
  });
});
