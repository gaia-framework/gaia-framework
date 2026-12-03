import type { Conversation } from '@gaia-framework/browser-sdk';

export const getConversationActivityTime = (conversation: Conversation): number => {
  const activityValue = conversation.lastActivityAt || conversation.createdAt;

  if (!activityValue) {
    return 0;
  }

  return new Date(activityValue).getTime();
};

export const sortConversationsByActivity = <T extends Conversation>(conversations: T[]): T[] => {
  return [...conversations].sort((left, right) => {
    const activityDelta = getConversationActivityTime(right) - getConversationActivityTime(left);

    if (activityDelta !== 0) {
      return activityDelta;
    }

    const leftCreatedAt = left.createdAt ? new Date(left.createdAt).getTime() : 0;
    const rightCreatedAt = right.createdAt ? new Date(right.createdAt).getTime() : 0;
    return rightCreatedAt - leftCreatedAt;
  });
};