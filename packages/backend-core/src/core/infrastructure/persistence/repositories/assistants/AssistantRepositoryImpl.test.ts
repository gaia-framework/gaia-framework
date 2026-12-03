import { expect } from 'chai';
import sinon from 'sinon';
import type { Assistant } from '../../../../domain/models/assistants/Assistant.js';
import type { AssistantDao } from '../../dao/AssistantDao.js';
import { KnexAssistantDao } from '../../dao/knex/KnexAssistantDao.js';
import { AssistantRepositoryImpl } from './AssistantRepositoryImpl.js';

const assistant: Assistant = {
  id: 'assistant-1',
  name: 'Assistant',
  description: '',
  model: 'model',
  instructions: 'Instructions',
  createdAt: 'now',
  createdBy: 'user-1',
};

describe('AssistantRepositoryImpl', () => {
  let sandbox: sinon.SinonSandbox;
  let dao: sinon.SinonStubbedInstance<AssistantDao>;
  let repository: AssistantRepositoryImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    dao = sandbox.createStubInstance(KnexAssistantDao);
    repository = new AssistantRepositoryImpl(dao);
  });

  afterEach(() => sandbox.restore());

  it('delegates reads and lists with the authenticated owner', async () => {
    dao.getAssistantForUser.resolves(assistant);
    dao.listAssistantsForUser.resolves([assistant]);

    expect(await repository.getAssistantForUser('assistant-1', 'user-1')).to.equal(assistant);
    expect(await repository.listAssistantsForUser('user-1')).to.deep.equal([assistant]);
    sinon.assert.calledOnceWithExactly(dao.getAssistantForUser, 'assistant-1', 'user-1');
    sinon.assert.calledOnceWithExactly(dao.listAssistantsForUser, 'user-1');
  });

  it('delegates deletion with the authenticated owner', async () => {
    dao.deleteAssistant.resolves(true);

    expect(await repository.deleteAssistant('assistant-1', 'user-1')).to.equal(true);
    sinon.assert.calledOnceWithExactly(dao.deleteAssistant, 'assistant-1', 'user-1');
  });
});
