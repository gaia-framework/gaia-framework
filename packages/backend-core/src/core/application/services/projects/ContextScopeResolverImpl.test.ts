import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ContextScopeResolverImpl } from './ContextScopeResolverImpl.js';
import { ConversationRepositoryImpl } from '../../../infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js';
import { KnexProjectRepository } from '../../../infrastructure/persistence/repositories/projects/KnexProjectRepository.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../domain/models/projects/ContextScope.js';

describe('Trusted project context resolution', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const conversations = sandbox.createStubInstance(ConversationRepositoryImpl);
    const projects = sandbox.createStubInstance(KnexProjectRepository);
    projects.get.callsFake(async (id, userId) => userId === 'owner' && ['a', 'b'].includes(id) ? {
      id, userId, name: id, instructions: '', pinned: false, revision: 1, createdAt: new Date(), updatedAt: new Date(), memoryMode: 'project-only',
    } : null);
    conversations.getConversationById.resolves({ id: 'chat', userId: 'owner', title: 'Chat', model: 'fixture', projectId: 'a' });
    return { conversations, projects, resolver: new ContextScopeResolverImpl(conversations, projects) };
  }

  it('derives the conversation scope and refuses captured scope changes on recovery', async () => {
    const { resolver } = fixture();
    const scope = await resolver.resolve('owner', 'chat');
    assert.deepEqual(scope, { version: 1, projectId: 'a', mode: 'project-only' });
    assert.equal(Object.isFrozen(scope), true);
    await assert.rejects(resolver.resolve('owner', 'chat', PERSONAL_CONTEXT_SCOPE), /scope changed/);
    await assert.rejects(resolver.resolve('owner', 'chat', { ...scope, projectId: 'b' }), /scope changed/);
    await assert.rejects(resolver.resolve('other', 'chat'), /not found/);
  });

  it('requires inherited scope for internal workers and rechecks project ownership', async () => {
    const { resolver, conversations, projects } = fixture();
    conversations.getConversationById.resolves({ id: 'worker', userId: 'owner', title: 'Worker', model: 'fixture', purpose: 'subagent' });
    await assert.rejects(resolver.resolve('owner', 'worker'), /parent context/);
    const scope = { version: 1, projectId: 'a', mode: 'project-only' } as const;
    assert.deepEqual(await resolver.resolve('owner', 'worker', scope), scope);
    projects.get.resolves(null);
    await assert.rejects(resolver.resolve('owner', 'worker', scope), /not found/);
  });

  it('preserves ordinary chats and rejects malformed restricted snapshots', async () => {
    const { resolver, conversations } = fixture();
    conversations.getConversationById.resolves({ id: 'chat', userId: 'owner', title: 'Chat', model: 'fixture' });
    assert.deepEqual(await resolver.resolve('owner', 'chat'), PERSONAL_CONTEXT_SCOPE);
    await assert.rejects(resolver.resolve('owner', 'chat', { version: 1, mode: 'project-only', projectId: null }), /Invalid context/);
  });
});
