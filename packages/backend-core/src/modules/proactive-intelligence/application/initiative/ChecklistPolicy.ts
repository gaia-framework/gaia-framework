import type { Account, Item } from '../Ports.js';
import { awake, hash } from '../Selection.js';
import { day, iso, sameDestination, type Candidate } from '../../domain/Insight.js';

export const version = 'private-checklist-v1';
export const refreshGap = day / 4;
export const refreshLimit = 4;

export interface Authority {
  enabled: boolean;
  model: string;
  modelLimit: number;
}

export interface Grant {
  userId: string;
  itemId: string;
  operation: 'report' | 'checklist';
  grantId: string;
  digest: string;
  revision: number;
  epoch: number;
  version: string;
  expires: number;
  uses: number;
  prepared: number | null;
  plan: string | null;
}

export function eligible(owner: Account, candidate: Candidate, policy: Authority, now: number): boolean {
  const settings = owner.settings;
  if (
    !policy.enabled ||
    !settings.enabled ||
    settings.paused ||
    !settings.categories.includes(candidate.kind)
  )
    return false;
  return (
    candidate.classification !== 'suggestion' &&
    candidate.actions.includes('draft') &&
    Date.parse(candidate.expiresAt) > now &&
    Date.parse(candidate.verifiedAt) <= now &&
    hasEvidencePermission(owner, candidate, now)
  );
}

function hasEvidencePermission(owner: Account, candidate: Candidate, now: number): boolean {
  const settings = owner.settings;
  if (candidate.projectId && !settings.sources.includes('project:' + candidate.projectId)) return false;
  if (candidate.assistantId && !settings.sources.includes('assistant:' + candidate.assistantId)) return false;

  const granted = (key: string) => owner.grantedAt?.[key] ?? owner.since;
  const since = Math.max(
    owner.since,
    granted('project:' + candidate.projectId),
    granted('assistant:' + candidate.assistantId),
  );
  return (
    candidate.evidence.length > 0 &&
    candidate.evidence.every(
      (evidence) =>
        settings.sources.includes(evidence.source) &&
        Date.parse(evidence.observedAt) >= Math.max(since, granted(evidence.source)) &&
        Date.parse(evidence.observedAt) <= now,
    )
  );
}

export function canDelegate(owner: Account, candidate: Candidate, policy: Authority): boolean {
  return (
    owner.settings.model &&
    owner.settings.investigate &&
    !!policy.model &&
    policy.modelLimit > 0 &&
    !candidate.assistantId &&
    !candidate.projectId &&
    candidate.classification === 'verified' &&
    candidate.evidence.every((evidence) => evidence.source === 'activity' || evidence.source === 'memory')
  );
}

export function isCurrent(grant: Grant | undefined, owner: Account, item: Item, now: number): grant is Grant {
  return (
    !!grant &&
    grant.version === version &&
    grant.epoch === owner.revision &&
    grant.userId === owner.userId &&
    grant.itemId === item.id &&
    grant.digest === item.digest &&
    grant.revision === item.revision &&
    Number(grant.expires) > now &&
    awake(item, now) &&
    item.expires > now
  );
}

export function canRefresh(
  owner: Account,
  candidate: Candidate,
  item: Item,
  grant: Grant,
  policy: Authority,
  now: number,
): boolean {
  return (
    eligible(owner, candidate, policy, now) &&
    isCurrent(grant, owner, item, now) &&
    item.userId === owner.userId &&
    sameDestination(item, candidate) &&
    hash(candidate) === item.digest &&
    grant.uses < refreshLimit &&
    (grant.prepared === null || Number(grant.prepared) <= now - refreshGap)
  );
}

const steps = {
  timing: 'Confirm the remaining time before making a decision.',
  owner: 'Confirm who owns the next step and when it is due.',
  status: 'Check whether anything has changed since the recorded result.',
  retry: 'Verify the last outcome before deciding whether to retry.',
  preparation: 'Collect the materials needed for the meeting.',
  handoff: 'Check that the dependency cleared and identify who can take the next step.',
  reply: 'Check for a reply or a more recent update before following up.',
  deadline: 'Verify the confirmed deadline and check for a change of time.',
  procedure: 'Compare the recorded steps with the success check before reusing this procedure.',
  comparison: 'Compare the same period and units, and check for gaps or resets in the readings.',
  discrepancy: 'Compare each original record and verify which one is current before correcting it.',
  device: 'Check the device’s latest reading and connection before relying on its reported state.',
  corroborate: 'Compare the sources and resolve any conflicting details.',
  resolve: 'Resolve the insight if no further follow-up is needed.',
};

type Step = keyof typeof steps;

const byKind: Partial<Record<Candidate['kind'], Step[]>> = {
  failure: ['retry'],
  meeting: ['preparation'],
  commitment: ['owner'],
  dependency: ['handoff', 'owner'],
  follow_up: ['reply', 'owner'],
  automation: ['procedure'],
  conflict: ['discrepancy'],
  device: ['device'],
  trend: ['comparison'],
};

function stepCodes(candidate: Candidate, now: number): Step[] {
  const result: Step[] = [];
  if (candidate.urgent || Date.parse(candidate.expiresAt) - now < day) result.push('timing');
  if (candidate.confirmedDueAt) result.push('deadline');
  if (new Set(candidate.evidence.map((e) => e.source)).size > 1) result.push('corroborate');
  result.push(...(byKind[candidate.kind] ?? ['status']));
  result.push('resolve');
  return result;
}

// Persist only finite step codes. Resolve evidence again before displaying the checklist.
export function prepareChecklist(candidate: Candidate, now: number): string {
  return JSON.stringify(stepCodes(candidate, now));
}

export function checklist(candidate: Candidate, prepared: number): string {
  const review = candidate.evidence.slice(0, 4).map((evidence) => '• Verify ' + evidence.label.slice(0, 120));
  return [
    'Private checklist · checked ' + iso(prepared),
    candidate.title,
    ...(candidate.confirmedDueAt ? ['Confirmed deadline · ' + candidate.confirmedDueAt] : []),
    ...review,
    ...stepCodes(candidate, prepared).map((code) => '• ' + steps[code]),
  ].join('\n');
}

export function delegationInput(candidate: Candidate): string {
  return JSON.stringify({
    title: candidate.title.slice(0, 160),
    summary: candidate.summary.slice(0, 480),
    evidence: candidate.evidence.slice(0, 3).map((evidence) => evidence.excerpt.slice(0, 320)),
  });
}
