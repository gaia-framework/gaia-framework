import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceInputService } from './VoiceInputService.js';
import { VoiceContextService } from '../session/VoiceContextService.js';
import { MessageRepositoryImpl } from '../../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js';
import { DefaultContentMediaService } from '../../media/DefaultContentMediaService.js';
import ModelServiceImpl from '../../../../domain/services/models/ModelServiceImpl.js';
import { ConversationContextServiceImpl } from '../../../../domain/services/chat/ConversationContextServiceImpl.js';
import type { VoiceIdentity } from '../../../../domain/models/voice/VoiceSession.js';
import type { Conversation } from '../../../../domain/models/conversation/Conversation.js';
import type { Message } from '../../../../domain/models/messages/Message.js';

describe('Voice input authority and durable identity', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const identity: VoiceIdentity = {
    userId: 'owner',
    conversationId: 'conversation',
    sessionId: 'session',
    epoch: 1,
    generation: 1
  };

  function fixture() {
    const context = sandbox.createStubInstance(VoiceContextService);
    const messages = sandbox.createStubInstance(MessageRepositoryImpl);
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const models = sandbox.createStubInstance(ModelServiceImpl);
    const history = sandbox.createStubInstance(ConversationContextServiceImpl);
    context.authorize.resolves({ id: 'conversation', userId: 'owner', model: 'openai/vision' } as Conversation);
    models.getModels.resolves([
      {
        id: 'openai/vision',
        providerModel: 'vision',
        displayName: 'Vision',
        type: 'llm',
        provider: 'openai',
        inputModalities: ['text', 'image']
      }
    ]);
    const saved = new Map<string, Message>();
    messages.getMessage.callsFake(async id => saved.get(id) ?? null);
    messages.save.callsFake(async message => {
      saved.set(message.id!, message);

      return message;
    });
    media.storeContentMedia.callsFake(async content => content as Message['content']);

    return {
      context,
      messages,
      media,
      models,
      history,
      service: new VoiceInputService(context, messages, media, models, history)
    };
  }

  it('authorizes before reading model/history/media or persisting input', async () => {
    const s = fixture();
    s.context.authorize.rejects(new Error('Forbidden'));

    await assert.rejects(s.service.persist(identity, 'What is shown?', 'command', ['foreign']));
    sinon.assert.notCalled(s.messages.getMessage);
    sinon.assert.notCalled(s.media.storeContentMedia);
    sinon.assert.notCalled(s.models.getModels);
    sinon.assert.notCalled(s.messages.save);
  });

  it('persists image-only input without fabricated text and rejects empty input', async () => {
    const s = fixture();
    const message = await s.service.persist(identity, '', 'image-only', ['image']);

    assert.deepEqual(message.content, [{ type: 'image', mediaId: 'image' }]);
    assert.deepEqual((await s.service.persist(identity, '', 'image-only', ['image'])).content, message.content);
    assert.equal(s.messages.save.callCount, 1);
    await assert.rejects(s.service.persist(identity, '', 'empty', []), /Send text or an image/);
  });

  it('keeps canonical media and one input across duplicate delivery, rejecting reuse for changed content', async () => {
    const s = fixture();
    const first = await s.service.persist(identity, 'Read this label', 'command', ['image', 'image']);
    const repeated = await s.service.persist(identity, 'Read this label', 'command', ['image']);

    assert.equal(first.id, repeated.id);
    sinon.assert.calledOnce(s.messages.save);
    assert.deepEqual(first.content, [{ type: 'text', text: 'Read this label' }, { type: 'image', mediaId: 'image' }]);
    assert.equal(s.media.storeContentMedia.firstCall.args[1].userId, 'owner');
    await assert.rejects(s.service.persist(identity, 'Changed request', 'command', ['image']), /different input/);
    sinon.assert.calledOnce(s.messages.save);
  });

  it('rejects foreign media and unsupported reasoning vision without saving a synthetic message', async () => {
    const s = fixture();
    s.media.storeContentMedia.rejects(new Error('Foreign image'));

    await assert.rejects(s.service.persist(identity, 'Read it', 'command', ['foreign']), /Foreign image/);
    sinon.assert.notCalled(s.messages.save);

    s.models.getModels.resolves([]);

    await assert.rejects(s.service.persist(identity, 'Read it', 'command', ['image']), /image-capable reasoning model/);
    sinon.assert.calledOnce(s.media.storeContentMedia);
    sinon.assert.notCalled(s.messages.save);
  });

  it('does not fetch vision model metadata for ordinary typed input', async () => {
    const s = fixture();

    await s.service.persist(identity, 'My reference is 731', 'command');

    sinon.assert.notCalled(s.models.getModels);
    sinon.assert.calledOnce(s.messages.save);
  });

  it('rejects arbitrary remote URLs and oversized upload data before the media adapter', async () => {
    const s = fixture();

    for (const data of [
      'https://foreign.invalid/image.png',
      'data:image/svg+xml;base64,AAAA',
      'x'.repeat(11_184_901),
      `data:image/png;base64,${Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64')}`
    ]) {
      await assert.rejects(s.service.uploadImage(identity, data), /8 MiB/);
    }

    sinon.assert.notCalled(s.media.storeContentMedia);

    s.media.storeContentMedia.resolves([{ type: 'image', mediaId: 'image' }]);

    assert.deepEqual(await s.service.uploadImage(identity, 'data:image/png;base64,AAAA'), { mediaId: 'image' });
    assert.equal(s.media.storeContentMedia.firstCall.args[1].listed, false);
  });
});
