import type { Account, Item } from './Ports.js';
import type { Candidate, Feedback } from '../domain/Insight.js';

export interface FeedbackContext {
  account: Account;
  candidate: Candidate;
  action: Feedback['action'];
}

const lessons = {
  wrong_timing:
    'I brought up this update at the wrong time. I should reconsider the timing of similar suggestions.',
  inaccurate: 'My interpretation was marked inaccurate. I should check the source before raising this again.',
  fewer: 'I was asked to suggest fewer updates like this. I should be more selective.',
  resolve: 'This update was marked resolved. That does not tell me whether my suggestion helped.',
};

export function feedbackReflection(row: Item, context: FeedbackContext) {
  const { account, candidate, action } = context;
  const p = account.settings;
  const base = {
    userId: row.userId,
    assistantId: row.assistantId,
    projectId: row.projectId,
    itemId: row.id,
    at: row.updatedAt,
  };
  if (action === 'undo') return base;
  if (
    !p.enabled ||
    p.paused ||
    p.shadow ||
    !p.personalize ||
    !p.reflectOnFeedback ||
    !p.sources.includes('identity') ||
    !p.sources.includes('learned') ||
    candidate.historical ||
    !Object.hasOwn(lessons, action)
  )
    return;
  const evidence = candidate.evidence[0];
  if (evidence?.source !== 'learned' || !evidence.messageId || !evidence.conversationId || !evidence.excerpt)
    return;
  return {
    ...base,
    record: {
      messageId: evidence.messageId,
      conversationId: evidence.conversationId,
      excerpt: evidence.excerpt,
      content: 'Insights feedback · ' + lessons[action as keyof typeof lessons],
    },
  };
}
