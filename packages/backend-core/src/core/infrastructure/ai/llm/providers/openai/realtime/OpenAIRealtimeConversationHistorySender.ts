import WebSocket from 'ws';
import { Message, TextContentItem } from '../../../../../../domain/models/messages/Message.js';

export interface RealtimeConversationHistoryReplayItem {
  role: 'user' | 'assistant';
  text: string;
  messageId?: string;
}

export class OpenAIRealtimeConversationHistorySender {
  send(socket: WebSocket, conversationHistory?: Message[]): RealtimeConversationHistoryReplayItem[] {
    const replayedItems: RealtimeConversationHistoryReplayItem[] = [];

    for (const message of conversationHistory ?? []) {
      const item = this.toConversationItem(message);
      if (!item) {
        continue;
      }

      socket.send(JSON.stringify({
        type: 'conversation.item.create',
        item,
      }));
      replayedItems.push({
        role: item.role as 'user' | 'assistant',
        text: this.getConversationItemText(item),
        ...(message.id?.trim() ? { messageId: message.id.trim() } : {}),
      });
    }

    return replayedItems;
  }

  private toConversationItem(message: Message): Record<string, unknown> | null {
    if (message.role !== 'user' && message.role !== 'assistant') {
      return null;
    }

    const text = message.content
      .filter((item): item is TextContentItem & { type: 'text' } => item.type === 'text')
      .map(item => item.text.trim())
      .filter(Boolean)
      .join('\n\n');

    if (!text) {
      return null;
    }

    return {
      type: 'message',
      role: message.role,
      content: [
        {
          type: message.role === 'user' ? 'input_text' : 'output_text',
          text,
        },
      ],
    };
  }

  private getConversationItemText(item: Record<string, unknown>): string {
    const content = Array.isArray(item.content) ? item.content : [];
    return content
      .map(contentPart => (
        contentPart && typeof contentPart === 'object' && 'text' in contentPart && typeof contentPart.text === 'string'
          ? contentPart.text
          : ''
      ))
      .join('');
  }
}
