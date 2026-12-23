import { v4 as uuidv4 } from 'uuid';
import { Message } from '../../../domain/models/messages/Message.js';
import { MessageDto } from '../../dtos/messages/responses/MessageDto.js';
import type { LLMInputContentItem, MessageContentInput } from '../../../domain/models/messages/Message.js';

export class MessageMapper {
  static toDto(message: Message<LLMInputContentItem>): MessageDto {
    return {
      id: message.id,
      sequence: message.sequence,
      role: message.role,
      content: message.content.map((item) => {
        if (item.type !== 'image' && item.type !== 'audio' && item.type !== 'video' && item.type !== 'document'
          && item.type !== 'file') {
          return item;
        }

        if (!item.mediaId || !item.url || !item.urlExpiresAt) {
          throw new Error('Resolved media is required for message delivery');
        }

        if (item.type === 'file') {
          return {
            type: 'file',
            mediaId: item.mediaId,
            url: item.url,
            urlExpiresAt: item.urlExpiresAt,
            fileName: item.fileName,
            mimeType: item.mimeType,
            fileSize: item.fileSize,
            ...(item.contentItemId ? { contentItemId: item.contentItemId } : {}),
          };
        }

        return {
          type: item.type,
          mediaId: item.mediaId,
          ...(message.role === 'user' && item.type === 'image' && item.editSelection
            ? { editSelection: item.editSelection } : {}),
          url: typeof item.url === 'string' ? item.url : Buffer.from(item.url).toString('base64'),
          urlExpiresAt: item.urlExpiresAt,
          ...(item.contentItemId ? { contentItemId: item.contentItemId } : {}),
        };
      }),
      timestamp: message.timestamp,
      conversationId: message.conversationId,
      realtime: message.realtime,
      voice: message.voice,
      ...(message.conversationSources ? { conversationSources: message.conversationSources } : {}),
      ...(message.webSources ? { webSources: message.webSources } : {}),
    };
  }

  static fromUserContentRequest(dto: { conversationId: string; content: MessageContentInput[] }): Message<MessageContentInput> {
    {
      return {
        id: uuidv4(),
        role: "user",
        content: dto.content,
        timestamp: new Date(),
        conversationId: dto.conversationId,
      }
    }
  }
}
