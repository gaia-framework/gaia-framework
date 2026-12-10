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

  it('rechecks Fresh status when a conversation changes after admission', async () => {
    const { resolver, conversations } = fixture();
    const regular = await resolver.resolve('owner', 'chat');
    conversations.getConversationById.resolves({ id: 'chat', userId: 'owner', title: 'Chat', model: 'fixture', projectId: 'a', fresh: true });
    await assert.rejects(resolver.resolve('owner', 'chat', regular), /scope changed/);
    const fresh = await resolver.resolve('owner', 'chat');
    assert.equal(fresh.fresh, true);
    assert.deepEqual(await resolver.resolve('owner', 'chat', fresh), fresh);
  });
  it('checks the current parent when an old delegated worker tries to reuse its captured scope', async () => {
    const { conversations, projects } = fixture();
    conversations.getConversationById.withArgs('child').resolves({ id: 'child', title: 'Worker', userId: 'owner', model: 'fixture', purpose: 'subagent' });
    conversations.getConversationById.withArgs('parent').resolves({ id: 'parent', title: 'Chat', userId: 'owner', model: 'fixture', fresh: true });
    const workers = { getByConversationId: async () => ({ parentConversationId: 'parent' }) };
    const resolver = new ContextScopeResolverImpl(conversations, projects, undefined, workers as unknown as ConstructorParameters<typeof ContextScopeResolverImpl>[3]);
    await assert.rejects(resolver.resolve('owner', 'child', PERSONAL_CONTEXT_SCOPE), /scope changed/);
    const fresh = { ...PERSONAL_CONTEXT_SCOPE, fresh: true as const };
    assert.deepEqual(await resolver.resolve('owner', 'child', fresh), fresh);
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
