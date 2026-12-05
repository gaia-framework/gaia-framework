import type { Message, MessageContentInput } from '../../models/messages/Message.js';

export function hasVideoInput(message: Pick<Message<MessageContentInput>, 'content'>): boolean {
  return message.content.some(item => item.type === 'video');
}

/** The saved attachment remains available to a later model that can inspect it. */
export function projectVideoHistory(history: Message[], acceptsVideo: boolean): Message[] {
  if (acceptsVideo) return history;

  const note = '[Earlier video attachment. Use earlier replies for reported findings. This model cannot inspect the clip directly.]';

  return history.map(message => hasVideoInput(message) ? {
    ...message,
    content: message.content.map(item => item.type === 'video' ? { type: 'text', text: note } : item),
  } : message);
}
