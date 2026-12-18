import { ContextScopeResolverImpl } from '../../projects/ContextScopeResolverImpl.js';
import { personalContextScopes } from '../../projects/PersonalContextScopes.test.fixture.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceContextService } from './VoiceContextService.js';
import { ConversationRepositoryImpl } from '../../../../infrastructure/persistence/repositories/conversations/ConversationRepositoryImpl.js';
import { ConversationContextServiceImpl } from '../../../../domain/services/chat/ConversationContextServiceImpl.js';
import { MemoryContextAppServiceImpl } from '../../memory/MemoryContextAppServiceImpl.js';
import { RealtimeWorkingContextRegistry } from '../../realtime/RealtimeWorkingContextRegistry.js';
import type { VoiceTextPolicy } from '../../../../domain/ports/speech/VoiceTextPolicy.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import type { Conversation } from '../../../../domain/models/conversation/Conversation.js';

describe('Live restoration context', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const policy: VoiceTextPolicy = {
    instructions: 'GAIA voice behavior',
    taskInstructions: '',
    count: text => text.length,
    truncate: (text, tokens) => text.slice(0, tokens)
  };

  function fixture(messages: Message[] = []) {
    const conversations = sandbox.createStubInstance(ConversationRepositoryImpl);
    const history = sandbox.createStubInstance(ConversationContextServiceImpl);
    const memory = sandbox.createStubInstance(MemoryContextAppServiceImpl);
    const registry = new RealtimeWorkingContextRegistry();
    const briefings = { enabled: sandbox.stub<[string], Promise<boolean>>().resolves(false) };
    const scopes = sandbox.createStubInstance(ContextScopeResolverImpl);
    scopes.resolve.callsFake(personalContextScopes.resolve);
    conversations.getConversationById.resolves({ id: 'conversation', userId: 'owner' } as Conversation);
    history.getRecentMessages.resolves(messages);
    memory.composeInstructions.callsFake(async (_user, instructions) => instructions!);

    return {
      conversations,
      briefings,
      scopes,
      history,
      memory,
      registry,
      service: new VoiceContextService(conversations,
      history,
      policy,
      registry,
      memory,
      scopes,
      briefings)
    };
  }

  function message(id: string, text: string): Message {
    return {
      id,
      conversationId: 'conversation',
      role: 'user',
      timestamp: new Date(),
      content: [{ type: 'text', text }]
    };
  }

  it('reserves local playback commands only on personal calls with spoken briefings enabled', async () => {
    const s = fixture();
    const prepare = () => s.service.prepare('owner', 'conversation', 'connection');
    assert.doesNotMatch((await prepare()).instructions, /device playback command/);
    s.briefings.enabled.resolves(true);
    const regular = await prepare();
    assert.match(regular.instructions, /device playback command/);
    assert.match(regular.playbackGuidance!, /Do not delegate/);
    s.briefings.enabled.rejects(new Error('Unavailable'));
    assert.doesNotMatch((await prepare()).instructions, /device playback command/);
    s.briefings.enabled.resetHistory();
    s.briefings.enabled.resolves(true);
    s.scopes.resolve.resolves({ version: 1, mode: 'default', projectId: null, fresh: true });
    assert.doesNotMatch((await prepare()).instructions, /device playback command/);
    s.scopes.resolve.resolves({ version: 1, mode: 'project-only', projectId: 'a' });
    assert.doesNotMatch((await prepare()).instructions, /device playback command/);
    s.scopes.resolve.callsFake(personalContextScopes.resolve);
    s.conversations.getConversationById.resolves({ id: 'conversation', userId: 'owner', assistantId: 'named' } as Conversation);
    assert.doesNotMatch((await prepare()).instructions, /device playback command/);
    sinon.assert.notCalled(s.briefings.enabled);
  });

  it('honors Only when I ask when the policy changes between ownership and scope checks', async () => {
    const s = fixture();
    s.briefings.enabled.resolves(true);
    const scope = { version: 1, mode: 'default', projectId: null } as const;
    s.scopes.resolve.resolves({ ...scope, workUpdates: 'on_request' });
    const prepared = await s.service.prepare('owner', 'conversation', 'connection');
    sinon.assert.notCalled(s.briefings.enabled);
    assert.equal(prepared.playbackGuidance, undefined);
    assert.match(prepared.instructions, /Do not volunteer pending work/);
    s.scopes.resolve.resolves(scope);
    assert.equal(await prepared.checkMemory!(), false);
  });

  it('keeps same-chat speech history on Fresh reconnect and revokes an already open regular call', async () => {
    const s = fixture([message('spoken', 'We just discussed the microphone.')]);
    const basic = {version: 1, mode: 'default', projectId: null} as const;
    let fresh = false;
    s.scopes.resolve.callsFake(async () => fresh ? {...basic, fresh: true} : basic);
    s.memory.composeInstructions.callsFake(async (_, label, scope) =>
      scope?.fresh ? label! : label + '<memory>outside fact</memory>');
    const first = await s.service.prepare('owner', 'conversation', 'regular');
    assert.doesNotMatch(first.instructions, /saved Activity assignments/);
    assert(first.history.some(item => item.text.includes('outside fact')));
    fresh = true;
    assert.equal(await first.checkMemory!(), false);
    const next = await s.service.prepare('owner', 'conversation', 'fresh');
    assert.match(next.instructions, /saved Activity assignments and routines are unavailable/);
    assert.deepEqual(next.history, [{role: 'user', text: 'We just discussed the microphone.'}]);
    assert.equal(await next.checkMemory!(), true);
  });
  it('does not read history or memory before ownership is established', async () => {
    const s = fixture();
    s.conversations.getConversationById.resolves(undefined);

    await assert.rejects(s.service.prepare('foreign', 'conversation', 'connection'), /not found/);
    sinon.assert.notCalled(s.history.getRecentMessages);
    sinon.assert.notCalled(s.memory.composeInstructions);
  });

  it('retains useful recent history when one message exceeds the budget without claiming full coverage', async () => {
    const s = fixture([message('small', 'earlier fact'), message('huge', 'x'.repeat(30_000))]);
    const context = await s.service.prepare('owner', 'conversation', 'connection');

    assert.equal(context.history.length, 2);

    assert(context.history[1].text.startsWith('[Excerpt'));
    assert(context.history.reduce((sum, item) => sum + policy.count(item.text) + 16, 0) <= 8_000);

    assert.deepEqual(s.registry.snapshot('connection'), { conversationId: 'conversation', state: 'known', messageIds: ['small'] });
  });

  it('scopes restored voice memory and refuses hydration after project access is revoked', async () => {
    const s = fixture();
    const strict = { version: 1, projectId: 'project-a', mode: 'project-only' } as const;
    s.scopes.resolve.resolves(strict);
    await s.service.prepare('owner', 'conversation', 'connection');
    assert.deepEqual(s.memory.composeInstructions.firstCall.args[2], strict);

    s.memory.composeInstructions.resetHistory();
    s.history.getRecentMessages.resetHistory();
    s.scopes.resolve.rejects(new Error('Project no longer accessible'));
    await assert.rejects(s.service.prepare('owner', 'conversation', 'connection'), /no longer accessible/);
    sinon.assert.notCalled(s.memory.composeInstructions);
    sinon.assert.notCalled(s.history.getRecentMessages);
  });

  it('bounds caller speech guidance and adds it without replacing GAIA behavioral instructions', async () => {
    const s = fixture();

    assert.equal(s.service.validateVoiceInstructions('  Speak Spanish.  '), 'Speak Spanish.');
    assert.equal(s.service.validateVoiceInstructions('  '), undefined);
    assert.throws(() => s.service.validateVoiceInstructions('x'.repeat(2_049)), /call limit/);

    const context = await s.service.prepare('owner', 'conversation', 'connection', 'Speak Spanish.');
    assert(context.instructions.startsWith(policy.instructions));
    assert(context.instructions.includes('Speak Spanish.'));
    assert(context.instructions.includes('Your backend owns task execution and permissions'));

    assert.deepEqual(context.history, []);
  });

  it('keeps personal memory in bounded reference data and preserves the trusted voice prompt', async () => {
    const s = fixture(Array.from({ length: 200 }, (_, index) => message(String(index), 'x')));
    s.memory.composeInstructions.callsFake(async (_user, instructions) => instructions + '\n' + 'memory'.repeat(2_000));
    const context = await s.service.prepare('owner', 'conversation', 'connection');

    assert(context.instructions.startsWith(policy.instructions + '\n\n'));
    assert(context.instructions.includes('Say when the evidence is insufficient.'));
    assert(!context.instructions.includes('memory'.repeat(2)));
    assert.equal(context.history.length, 128);
    assert.equal(context.history[0].role, 'user');

    assert(context.history[0].text.includes('reference data'));
    assert(context.history[0].text.length <= 1_000);

    assert.equal(context.history.at(-1)?.text, 'x');
  });

  it('distinguishes a prior call from the resumed session even when the words match', async () => {
    const spoken = (id: string, sessionId: string): Message => ({
      ...message(id, 'Two tacos.'), voice: { kind: 'spoken', sessionId }
    });
    const s = fixture([spoken('previous', 'previous-call'), spoken('current', 'resumed-call')]);
    const context = await s.service.prepare('owner', 'conversation', 'connection', undefined, 'resumed-call');

    assert.deepEqual(context.history, [
      { role: 'user', text: '[Earlier voice call]\nTwo tacos.' },
      { role: 'user', text: 'Two tacos.' }
    ]);
  });

  it('labels execution output as task context and clears coverage on release', async () => {
    const result = {
      ...message('task-result', 'Task completed'),
      role: 'assistant' as const,
      voice: { kind: 'task_result' as const, sessionId: 'session', taskId: 'task' }
    };
    const s = fixture([result]);
    const context = await s.service.prepare('owner', 'conversation', 'connection');
    assert(context.history[0].text.startsWith('[GAIA task result; not a spoken caption]'));
    s.service.release('connection');

    assert.equal(s.registry.snapshot('connection').state, 'unknown');
  });
});
