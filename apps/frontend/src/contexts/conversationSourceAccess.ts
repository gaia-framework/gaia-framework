import type { Conversation } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../types';

type Summary = Pick<Conversation, 'id' | 'fresh'>;

// A partial sidebar is not an access list. Only suppress a cached citation
// when the client has positive evidence of a change. The API checks each open.
export function conversationSourceAccess(
  conversations: readonly Summary[] = [],
  deleted?: ReadonlySet<string>,
  recallEnabled?: boolean,
  activeId?: string | null,
  activeFresh?: boolean,
) {
  const hidden = new Set(deleted);
  for (const chat of conversations) {
    if (chat.fresh) hidden.add(chat.id);
  }
  const disabled = recallEnabled === false || activeFresh || (activeId && hidden.has(activeId));
  const allows = (id: string) => !disabled && !hidden.has(id);

  function visibleMessages(messages: ChatMessage[]) {
    if (!disabled && !hidden.size) return messages;
    return messages.map(message => {
      const sources = message.conversationSources;
      if (!sources?.length) return message;
      const visible = sources.filter(source => allows(source.conversationId));
      if (sources.length === visible.length) return message;
      return { ...message, conversationSources: visible.length ? visible : undefined };
    });
  }

  return { allows, visibleMessages };
}
