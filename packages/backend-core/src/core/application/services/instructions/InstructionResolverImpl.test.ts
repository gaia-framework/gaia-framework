import type { ProjectRepository } from '../../../domain/ports/repositories/conversations/ProjectRepository.js';
import { expect } from 'chai';
import sinon from 'sinon';
import type { UserInstructionService } from '../../../../shared/application/services/users/UserInstructionService.js';
import type { AssistantService } from '../../../domain/services/assistants/AssistantService.js';
import type { ConversationService } from '../../../domain/services/conversations/ConversationService.js';
import { InstructionResolverImpl } from './InstructionResolverImpl.js';

describe('InstructionResolverImpl', () => {
  const getProject = sinon.stub();
  const getConversationById = sinon.stub();
  const getAssistantForUser = sinon.stub();
  const getUserInstructions = sinon.stub();
  const conversations = { getConversationById } as unknown as ConversationService;
  const assistants = { getAssistantForUser } as unknown as AssistantService;
  const userInstructions = { get: getUserInstructions } as unknown as UserInstructionService;
  const resolver = new InstructionResolverImpl(conversations, assistants, userInstructions, {
    defaultSystemMessage: 'Bundled default',
    memoryMessagePrefix: 'Memory',
    conversationRecapInstructions: 'Recap',
  }, { get: getProject } as unknown as ProjectRepository);

  beforeEach(() => {
    getConversationById.reset();
    getProject.reset();
    getAssistantForUser.reset();
    getUserInstructions.reset();
  });

  it('snapshots explicit conversation personalization without loading user preferences', async () => {
    expect(await resolver.resolveConversationPersonalizationSnapshot('user-1', ' Thread preference '))
      .to.equal('Thread preference');
    sinon.assert.notCalled(getUserInstructions);
  });

  it('snapshots user-global personalization when conversation instructions are omitted', async () => {
    getUserInstructions.resolves({ instructions: 'Global preference', updatedAt: null });
    expect(await resolver.resolveConversationPersonalizationSnapshot('user-1')).to.equal('Global preference');
  });

  it('composes the current Assistant identity with conversation personalization', async () => {
    getConversationById.resolves({
      assistantId: 'assistant-1',
      instructions: 'Conversation personalization',
    });
    getAssistantForUser.resolves({ instructions: 'Current Assistant identity' });

    expect(await resolver.resolve({ userId: 'user-1', conversationId: 'conversation-1' }))
      .to.equal('Current Assistant identity\n\nConversation personalization');
  });

  it('uses an already-authorized Assistant consistently without loading it again', async () => {
    expect(await resolver.resolve({
      userId: 'user-1',
      conversationId: 'conversation-1',
      resolvedConversation: {
        assistantId: 'assistant-1',
        instructions: 'Conversation personalization',
      },
      resolvedAssistant: {
        id: 'assistant-1',
        instructions: 'Authorized Assistant identity',
      },
    })).to.equal('Authorized Assistant identity\n\nConversation personalization');
    sinon.assert.notCalled(getConversationById);
    sinon.assert.notCalled(getAssistantForUser);
  });

  it('uses the updated Assistant identity for a later invocation of the same conversation', async () => {
    getConversationById.resolves({ assistantId: 'assistant-1', instructions: 'Thread preference' });
    getAssistantForUser.onFirstCall().resolves({ instructions: 'Assistant revision A' });
    getAssistantForUser.onSecondCall().resolves({ instructions: 'Assistant revision B' });

    expect(await resolver.resolve({ userId: 'user-1', conversationId: 'conversation-1' }))
      .to.equal('Assistant revision A\n\nThread preference');
    expect(await resolver.resolve({ userId: 'user-1', conversationId: 'conversation-1' }))
      .to.equal('Assistant revision B\n\nThread preference');
  });

  it('selects rendered prompts and explicit instructions ahead of conversation personalization', async () => {
    getConversationById.resolves({ assistantId: 'assistant-1', instructions: 'Thread preference' });
    getAssistantForUser.resolves({ instructions: 'Assistant identity' });

    expect(await resolver.resolve({
      userId: 'user-1',
      conversationId: 'conversation-1',
      renderedPrompt: 'Rendered task',
      explicitInstructions: 'Explicit task',
    })).to.equal('Assistant identity\n\nRendered task');
    expect(await resolver.resolve({
      userId: 'user-1',
      conversationId: 'conversation-1',
      explicitInstructions: 'Explicit task',
    })).to.equal('Assistant identity\n\nExplicit task');
  });

  it('fails when a conversation references a missing Assistant', async () => {
    getConversationById.resolves({ assistantId: 'missing-assistant' });
    getAssistantForUser.resolves(undefined);

    let error: unknown;
    try {
      await resolver.resolve({ userId: 'user-1', conversationId: 'conversation-1' });
    } catch (caught) {
      error = caught;
    }
    expect(error).to.be.instanceOf(Error);
    expect((error as Error).message).to.equal('Assistant with ID missing-assistant not found');
  });

  it('uses user-global instructions only when enabled and no conversation snapshot exists', async () => {
    getUserInstructions.resolves({ instructions: 'Global preference', updatedAt: null });

    expect(await resolver.resolve({ userId: 'user-1' })).to.equal('Global preference');
    expect(await resolver.resolve({ userId: 'user-1', useUserInstructions: false }))
      .to.equal('Bundled default');
  });

  it('keeps explicitly cleared conversation personalization independent from later global changes', async () => {
    getConversationById.resolves({ instructions: null });
    getUserInstructions.resolves({ instructions: 'New global preference', updatedAt: null });

    expect(await resolver.resolve({ userId: 'user-1', conversationId: 'conversation-1' }))
      .to.equal('Bundled default');
    sinon.assert.notCalled(getUserInstructions);
  });

  it('adds project instructions between Assistant identity and chat personalization', async () => {
    getConversationById.resolves({ assistantId: 'assistant-1', projectId: 'project-1', instructions: 'Chat preference' });
    getAssistantForUser.resolves({ instructions: 'Assistant identity' });
    getProject.resolves({ instructions: 'Project context' });

    const instructions = await resolver.resolve({ userId: 'user-1', conversationId: 'conversation-1' });

    expect(instructions).to.equal('Assistant identity\n\nProject context\n\nChat preference');
    sinon.assert.calledWithExactly(getProject, 'project-1', 'user-1');
    sinon.assert.notCalled(getUserInstructions);
  });

  it('keeps the bundled fallback when project instructions are the only customization', async () => {
    getProject.resolves({ instructions: 'Project context' });

    const instructions = await resolver.resolve({ userId: 'user-1', resolvedConversation: { projectId: 'project-1' } });

    expect(instructions).to.equal('Bundled default\n\nProject context');
  });

  it('keeps project context alongside a per-request prompt without copying chat preferences', async () => {
    getProject.resolves({ instructions: 'Project context' });

    const instructions = await resolver.resolve({
      userId: 'user-1',
      renderedPrompt: 'Task prompt',
      resolvedConversation: { projectId: 'project-1', instructions: 'Chat preference' },
    });

    expect(instructions).to.equal('Project context\n\nTask prompt');
  });

  it('reads current project instructions on each new resolution while earlier snapshots remain unchanged', async () => {
    getProject.onFirstCall().resolves({ instructions: 'Revision one' });
    getProject.onSecondCall().resolves({ instructions: 'Revision two' });
    const input = { userId: 'user-1', resolvedConversation: { projectId: 'project-1' } };

    const previous = await resolver.resolve(input);
    const next = await resolver.resolve(input);

    expect(previous).to.equal('Bundled default\n\nRevision one');
    expect(next).to.equal('Bundled default\n\nRevision two');
  });

  it('fails closed when the project is missing or belongs to someone else', async () => {
    getProject.resolves(null);

    let failure: unknown;
    try {
      await resolver.resolve({ userId: 'other', resolvedConversation: { projectId: 'private' } });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    sinon.assert.calledWithExactly(getProject, 'private', 'other');
  });

  it('does not load project state for an ordinary conversation', async () => {
    const instructions = await resolver.resolve({ userId: 'user-1', resolvedConversation: { instructions: 'Existing preference' } });

    expect(instructions).to.equal('Existing preference');
    sinon.assert.notCalled(getProject);
  });
});
