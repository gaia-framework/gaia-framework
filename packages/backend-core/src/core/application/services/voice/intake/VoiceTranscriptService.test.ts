import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceTranscriptService } from './VoiceTranscriptService.js';
import { RealtimeWorkingContextRegistry } from '../../realtime/RealtimeWorkingContextRegistry.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { MessageRepositoryImpl } from '../../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js';
import type { VoiceIdentity, VoiceTranscriptUpdate } from '../../../../domain/models/voice/VoiceSession.js';

describe('Batched Live transcript materialization', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const identity: VoiceIdentity = {
    sessionId: 'session',
    conversationId: 'conversation',
    userId: 'owner',
    epoch: 1,
    generation: 1
  };
  const updates: VoiceTranscriptUpdate[] = ['reply', 'reply', 'ack'].map((id, n) => ({
    fragment: {
      id: `fragment-${n}`,
      sessionId: 'session',
      epoch: 1,
      sequence: n + 1,
      speaker: 'assistant',
      text: 'Mm. ',
      startMs: n * 200,
      endMs: (n + 1) * 200,
      receivedAt: n
    },
    entry: {
      id,
      messageId: `${id}-message`,
      sessionId: 'session',
      epoch: 1,
      speaker: 'assistant',
      index: n === 2 ? 1 : 0,
      revision: n + 1,
      text: `Caption ${n}`,
      startMs: 0,
      endMs: (n + 1) * 200,
      partial: true
    },
  }));

  it('materializes the latest caption per entry and includes every message in the reasoning context', async () => {
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    sessions.appendFragments.resolves(true);
    const messages = sandbox.createStubInstance(MessageRepositoryImpl);
    const context = { getRecentMessages: sandbox.stub().resolves([]), invalidate: sandbox.stub().resolves() };
    const registry = new RealtimeWorkingContextRegistry();
    registry.start('connection', 'conversation');
    registry.setKnownMessages('connection', []);
    const service = new VoiceTranscriptService(sessions, messages, context, registry);
    messages.save.onFirstCall().callsFake(async message => ({ ...message, sequence: 8 }));
    messages.save.onSecondCall().callsFake(async message => ({ ...message, sequence: 10 }));
    const created = sandbox.spy();

    await service.persistBatch(identity, 'connection', updates, created);
    assert.deepEqual(created.args, [['reply-message', 8], ['ack-message', 10]]);

    sinon.assert.calledOnce(sessions.appendFragments);
    assert.equal(sessions.appendFragments.firstCall.args[1].length, 3);
    assert.deepEqual(messages.save.getCalls().map(call => [call.args[0].id, call.args[0].content]), [
      ['reply-message', [{ type: 'text', text: 'Caption 1' }]],
      ['ack-message', [{ type: 'text', text: 'Caption 2' }]],
    ]);
    assert.deepEqual(registry.snapshot('connection'), { conversationId: 'conversation', state: 'known', messageIds: ['reply-message', 'ack-message'] });
    sinon.assert.calledOnce(context.invalidate);

    const entry = updates[1].entry;
    messages.getMessage.resolves({ id: entry.messageId, role: entry.speaker, content: [], sequence: 8 });
    await service.persistBatch(identity, 'connection', [updates[1]], created);
    sinon.assert.calledOnce(messages.updateContent);
    sinon.assert.calledTwice(created);
  });

  it('keeps context unknown after a failed batch rather than publishing an unpersisted message', async () => {
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    sessions.appendFragments.rejects(new Error('Database unavailable'));
    const messages = sandbox.createStubInstance(MessageRepositoryImpl);
    const context = { getRecentMessages: sandbox.stub().resolves([]), invalidate: sandbox.stub().resolves() };
    const registry = new RealtimeWorkingContextRegistry();
    registry.start('connection', 'conversation');
    registry.setKnownMessages('connection', []);

    await assert.rejects(new VoiceTranscriptService(sessions, messages, context, registry).persistBatch(identity, 'connection', updates));
    assert.equal(registry.snapshot('connection').state, 'unknown');
    sinon.assert.notCalled(messages.save);
  });
});
