import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceIdentity } from '../../../../domain/models/voice/VoiceSession.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import type { MessageRepository } from '../../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { ContentMediaService } from '../../../../domain/ports/services/media/ContentMediaService.js';
import type { ModelService } from '../../../../domain/services/models/ModelService.js';
import type { ConversationContextService } from '../../../../domain/services/chat/ConversationContextService.js';
import { VoiceContextService } from '../session/VoiceContextService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

/** User-authored input uses GAIA's normal media authority and becomes a single durable Run trigger. */
@injectable()
export class VoiceInputService {
  constructor(
    @inject(CoreTypes.VoiceContextService) private readonly context: VoiceContextService,
    @inject(CoreTypes.MessageRepository) private readonly messages: MessageRepository,
    @inject(CoreTypes.ContentMediaService) private readonly media: ContentMediaService,
    @inject(CoreTypes.ModelService) private readonly models: ModelService,
    @inject(CoreTypes.ConversationContextService) private readonly history: ConversationContextService
  ) {}

  async persist(identity: VoiceIdentity, text: string, commandId: string, imageMediaIds: string[] = []): Promise<Message> {
    if (!text.trim() && !imageMediaIds.length)
      throw new AppError(422, 'Send text or an image.', { code: 'voice_input_empty' });

    const conversation = await this.context.authorize(identity.userId, identity.conversationId);
    const id = this.messageId(identity, commandId);
    const existing = await this.messages.getMessage(id);

    if (existing) {
      const priorText = existing.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('');
      const priorImages = existing.content.flatMap(item => item.type === 'image' ? [item.mediaId] : []);

      if (existing.conversationId !== identity.conversationId || priorText !== text
        || JSON.stringify(priorImages) !== JSON.stringify([...new Set(imageMediaIds)])) {
        throw new AppError(409, 'This voice command ID already identifies different input.', { code: 'voice_input_conflict' });
      }

      await this.history.invalidate(identity.userId, identity.conversationId);

      return existing;
    }
    if (imageMediaIds.length) {
      const model = (await this.models.getModels()).find(candidate => candidate.id === conversation.model);

      if (!model?.inputModalities?.includes('image') || model.disabled) {
        throw new AppError(422, 'Select an image-capable reasoning model for this conversation before sharing images.',
          { code: 'voice_reasoning_vision_unavailable' });
      }
    }

    const content = await this.media.storeContentMedia([
      ...(text.trim() ? [{ type: 'text' as const, text }] : []),
      ...[...new Set(imageMediaIds)].map(mediaId => ({ type: 'image' as const, mediaId })),
    ], {
      userId: identity.userId,
      conversationId: identity.conversationId,
      messageId: id,
      scope: 'voice_input'
    });
    const message = await this.messages.save({
      id,
      conversationId: identity.conversationId,
      role: 'user',
      timestamp: new Date(),
      content
    });

    await this.history.invalidate(identity.userId, identity.conversationId);

    return message;
  }

  async uploadImage(identity: VoiceIdentity, dataUrl: string): Promise<{ mediaId: string }> {
    await this.context.authorize(identity.userId, identity.conversationId);

    if (dataUrl.length > 11_184_900 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)
      || Buffer.byteLength(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64') > 8 * 1024 * 1024) {
      throw new AppError(422, 'Use a PNG, JPEG, or WebP image up to 8 MiB.', { code: 'voice_image_invalid' });
    }

    const [image] = await this.media.storeContentMedia([{ type: 'image', url: dataUrl }], {
      userId: identity.userId,
      conversationId: identity.conversationId,
      scope: 'voice_attachment',
      origin: 'conversation_attachment',
      listed: false,
    });

    if (image?.type !== 'image')
      throw new Error('Voice image could not be stored');

    return { mediaId: image.mediaId };
  }

  private messageId(identity: VoiceIdentity, commandId: string): string {
    const hash = createHash('sha256').update(`${identity.sessionId}:${identity.epoch}:${commandId}`).digest('hex');

    return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  }
}
