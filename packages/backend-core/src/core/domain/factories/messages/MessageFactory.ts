import { v4 as uuidv4 } from 'uuid';
import { Message, MessageContentInput } from '../../models/messages/Message.js';

export class MessageFactory {
  static create<TContent extends MessageContentInput>(message: Message<TContent>): Message<TContent> {
    return {
      id: message.id || uuidv4(),
      sequence: message.sequence,
      role: message.role,
      content: message.content,
      timestamp: message.timestamp || new Date(),
      conversationId: message.conversationId,
      realtime: message.realtime,
      ...(message.voice ? { voice: message.voice } : {}),
    }
  }
}
