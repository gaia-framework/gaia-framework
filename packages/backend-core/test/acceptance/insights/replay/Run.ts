import assert from 'node:assert/strict';
import { changedCommitments, checkWording, competingDeadlines } from './Commitments.js';
import {
  connectedRecovery,
  deliberateHolds,
  notificationRecovery,
  protectedDelivery,
  revokedDuringOutage,
} from './Delivery.js';

export async function deliveryReplay() {
  const projects = await competingDeadlines();
  const edited = await changedCommitments();
  const restored = await connectedRecovery();
  const recovery = await notificationRecovery();
  const receipts = await protectedDelivery();
  const focus = await deliberateHolds();
  const withheld = [];
  for (const reason of [
    'withdraw',
    'pause',
    'acknowledge',
    'expire',
    'delete',
    'offline',
    'quiet',
    'read',
  ] as const) {
    withheld.push(await revokedDuringOutage(reason));
  }
  const required =
    projects.expected +
    edited.expected +
    restored.expected +
    recovery.expected +
    receipts.expected +
    focus.expected;
  const notifications =
    projects.delivered +
    edited.delivered +
    restored.delivered +
    recovery.recovered +
    receipts.notices +
    focus.delivered;
  assert.equal(notifications, required);
  return {
    required,
    notifications,
    missed: required - notifications,
    intentionalHolds: {
      scope: projects.heldByScope,
      limit: projects.heldByLimit,
      cancelled: edited.cancelled,
      withheld,
    },
    delayed: {
      focus: focus.heldDuringFocus,
      source: restored.delayedUntilSourceRecovered,
      retryWhileBusy: recovery.blockedWhileBusy,
    },
    pushProbe: receipts,
  };
}

export function wordingReplay() {
  const results = checkWording();
  assert(results.exact >= 10, 'Lost exact deadline coverage');
  return results;
}
