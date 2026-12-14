import type { Preferences } from './Insight.js';

const optIns = [
  'voice',
  'toast',
  'push',
  'investigate',
  'semantic',
  'model',
  'personalize',
  'clarifyDates',
  'reflectOnFeedback',
  'respectAvailability',
] as const;

// An operator pause must never lock the owner into an existing grant.
// Compare against effective notification preferences, which have a separate store.
export function reducesAccess(current: Preferences, next: Preferences) {
  if (!next.enabled) return true;
  if (current.shadow && !next.shadow) return false;
  if (!current.enabled || (current.paused && !next.paused)) return false;
  if (next.sources.some((id) => !current.sources.includes(id))) return false;
  if (next.categories.some((kind) => !current.categories.includes(kind))) return false;
  if (optIns.some((key) => next[key] && !current[key])) return false;
  if (next.briefingTime !== null && next.briefingTime !== current.briefingTime) return false;
  return keepsSchedule(current, next);
}

function keepsSchedule(current: Preferences, next: Preferences) {
  return (
    next.dailyLimit <= current.dailyLimit &&
    (next.dailyModelLimit ?? 1000) <= (current.dailyModelLimit ?? 1000) &&
    next.level === current.level &&
    next.timeZone === current.timeZone &&
    next.quietStart === current.quietStart &&
    next.quietEnd === current.quietEnd
  );
}

const names: Record<string, string> = {
  memory: 'Saved memory',
  learned: 'Learned memory',
  identity: 'Adaptive Identity',
  activity: 'Tasks and Watchers',
  recall: 'Conversation recall',
  assistant: 'Assistant',
  project: 'Project',
  github: 'GitHub repository',
  mail: 'Mailbox',
  calendar: 'Calendar',
  device: 'Device',
  document: 'Linked documents',
};

// A disabled or disconnected provider cannot supply live names. Keep a way
// to revoke an existing grant without looking up the underlying resource.
export function unavailableGrant(id: string, position: number) {
  const kind = id.split(':')[0];
  const name = names[kind] ?? 'Source';
  return {
    id,
    kind: 'unavailable',
    label: id.includes(':') ? name + ' · Grant ' + (position + 1) : name,
    description: 'Currently unavailable. Clear this selection to remove access.',
  };
}
