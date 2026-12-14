import type { Account, Item } from './Ports.js';
import type { Candidate, Feedback } from '../domain/Insight.js';
import { observed } from './reliability/Behavior.js';

export interface FeedbackContext {
  account: Account;
  candidate: Candidate;
  action: Feedback['action'] | import('../domain/reliability/Policy.js').Outcome | 'investigate';
}

const lessons = {
  useful: 'This suggestion was helpful. I should look for similar situations.',
  bad_timing: 'This interruption came at the wrong time. I should reconsider the timing.',
  prefer_voice: 'A spoken update was preferred. I still need permission to speak.',
  prefer_push: 'A push update was preferred. I still need permission to send one.',
  accurate: 'The owner confirmed that this interpretation was accurate.',
  incorrect: 'The owner corrected my interpretation. I should recheck the evidence.',
  already_done: 'This was already handled. I should look for completion evidence.',
  missed: 'I missed something important to the owner. I should review similar updates.',
  wrong_timing:
    'I brought up this update at the wrong time. I should reconsider the timing of similar suggestions.',
  inaccurate: 'My interpretation was marked inaccurate. I should check the source before raising this again.',
  fewer: 'I was asked to suggest fewer updates like this. I should be more selective.',
  resolve: 'This update was marked resolved. That does not tell me whether my suggestion helped.',
};

const behaviorNotes = {
  behavior_snoozed:
    'The owner postponed this update. I do not know whether another time is generally better.',
  behavior_dismissed: 'The owner dismissed this update. The reason is unknown.',
  behavior_resolved_early:
    'The owner marked this resolved before an alert. I should check for completion before following up.',
  behavior_investigated:
    'The owner investigated this update promptly. That alone does not imply a preference.',
};

function timingEvidence(row: Item, candidate: Candidate) {
  const deadline = Date.parse(candidate.confirmedDueAt ?? '');
  if (!Number.isFinite(deadline)) return '';
  const delivered = row.alert?.deliveredAt ?? row.notified;
  if (delivered === null || delivered > row.updatedAt)
    return ' No alert was recorded before this feedback. I cannot tell from that alone why it was missed.';
  const remaining = Math.floor((deadline - delivered) / 60000);
  return remaining > 0
    ? ' The recorded alert left ' +
        remaining +
        ' minutes before the deadline. I should check whether that was enough time.'
    : ' The recorded alert left less than a minute before the deadline.';
}

export function feedbackReflection(row: Item, context: FeedbackContext, recorded?: string) {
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
  const behavior =
    p.reliability?.learnBehavior && account.continuity?.reviewBehavior
      ? observed(row, action, candidate)
      : undefined;
  const note =
    behavior && recorded === behavior
      ? behaviorNotes[behavior]
      : Object.hasOwn(lessons, action)
        ? lessons[action as keyof typeof lessons]
        : undefined;
  if (
    !p.enabled ||
    p.paused ||
    p.shadow ||
    !p.personalize ||
    !p.reflectOnFeedback ||
    !p.sources.includes('identity') ||
    !p.sources.includes('learned') ||
    candidate.historical ||
    !note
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
      content:
        'Insights feedback · ' +
        note +
        (action === 'missed' || action === 'bad_timing' ? timingEvidence(row, candidate) : ''),
    },
  };
}
