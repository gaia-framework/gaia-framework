import { day, type Candidate } from '../../domain/Insight.js';
import type { FeedbackContext } from '../FeedbackReflection.js';
import type { Item } from '../Ports.js';

// An inbox impression, silence, auto-resolution or a delivery receipt tells us
// nothing about what the owner prefers. Only positive user actions reach here.
export function observed(row: Item, action: FeedbackContext['action'], candidate: Candidate) {
  if (candidate.historical || candidate.classification === 'suggestion') return;
  switch (action) {
    case 'dismiss':
      return 'behavior_dismissed';
    case 'snooze':
      return 'behavior_snoozed';
    case 'resolve':
      if (
        row.notified === null &&
        !row.alert?.attempts &&
        !row.alert?.notificationId &&
        (!candidate.confirmedDueAt || Date.parse(candidate.confirmedDueAt) > row.updatedAt)
      )
        return 'behavior_resolved_early';
      break;
    case 'investigate': {
      const elapsed = row.updatedAt - (row.alert?.receivedAt ?? row.notified ?? row.createdAt);
      if (elapsed >= 0 && elapsed <= day / 24) return 'behavior_investigated';
      break;
    }
  }
}
