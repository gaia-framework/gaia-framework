import { sameDestination, type Candidate, type Evidence } from '../../domain/Insight.js';
import { currentLink, type Goal } from '../../domain/continuity/Continuity.js';
import type { Match } from '../Selection.js';

export function pendingUpdate({ row, candidate }: Match) {
  return !row.seen && row.reviewedDigest !== row.digest && !candidate.historical && !candidate.covered;
}

function messageKey(e: Evidence) {
  if (e.source && e.conversationId && e.messageId)
    return JSON.stringify([e.source, e.conversationId, e.messageId]);
}

function sameRecord(a: Evidence, b: Evidence) {
  if (!a.source || a.source !== b.source) return false;
  const key = messageKey(a);
  if (key && key === messageKey(b)) return true;
  if (!a.url || a.url !== b.url || !a.url.startsWith('https://') || !URL.canParse(a.url)) return false;
  const url = new URL(a.url);
  return !url.username && !url.password && url.pathname !== '/';
}

/** A shared chat, topic or repository name alone isn't evidence of a relationship. */
export function related(a: Candidate, b: Candidate) {
  return (
    !a.historical &&
    !b.historical &&
    a.key !== b.key &&
    sameDestination(a, b) &&
    a.evidence.some((x) => b.evidence.some((y) => sameRecord(x, y)))
  );
}

function bridgeGoals(links: Map<Match, Goal>, anchored: Set<Goal>) {
  const bridges = new Map<string, Set<Goal>>();
  for (const [{ row, candidate }, goal] of links) {
    if (!anchored.has(goal) || candidate.kind !== 'dependency' || candidate.key.startsWith('goal:')) continue;
    for (const evidence of candidate.evidence) {
      const message = messageKey(evidence);
      if (!message) continue;
      const key = JSON.stringify([row.userId, message, candidate.originatingCommitment]);
      const goals = bridges.get(key) ?? new Set<Goal>();
      goals.add(goal);
      bridges.set(key, goals);
    }
  }
  return bridges;
}

function resolveItem(
  item: Match,
  goals: Goal[],
  anchors: Map<Match, Goal>,
  bridges?: Map<string, Set<Goal>>,
) {
  const { row, candidate } = item;
  const allowed = goals.filter((g) => sameDestination(g, candidate));
  const choice = (g: Goal) => g.links?.find((v) => v.fingerprint === row.fingerprint);
  const confirmed = allowed.filter((g) => choice(g)?.excluded === false);
  // A single user confirmation resolves otherwise ambiguous evidence.
  if (confirmed.length) {
    // A stale decision still suppresses automatic matches until the owner reviews it.
    const current = confirmed.filter((g) => currentLink(choice(g), row.digest));
    return current.length === 1 ? current[0] : undefined;
  }

  const supported = new Set<Goal>();
  for (const [anchor, goal] of anchors) {
    if (anchor.row.userId === row.userId && related(anchor.candidate, candidate)) supported.add(goal);
  }
  if (bridges) {
    for (const evidence of candidate.evidence) {
      const message = messageKey(evidence);
      if (!message) continue;
      // Legacy links have no origin key. For new evidence a single message
      // can contain several different commitments, so require the exact one.
      for (const origin of [candidate.key, undefined]) {
        for (const g of bridges.get(JSON.stringify([row.userId, message, origin])) ?? []) supported.add(g);
      }
    }
  }
  const matches = allowed.filter((g) => supported.has(g) && !choice(g)?.excluded);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * Use the same live evidence for the board, history, catch-up and delivery.
 * A dependency can bridge its exact originating message to a commitment, but
 * never follow an arbitrary chain of shared URLs, tasks or conversations.
 */
export function resolveSituations(items: Match[], goals: Goal[], verified: boolean) {
  const active = goals.filter((g) => g.state === 'active');
  const anchors = new Map<Match, Goal>();
  const neighbors: Match[] = [];
  for (const item of items) {
    const c = item.candidate;
    if (c.historical || !sameDestination(item.row, c)) continue;
    if (!c.key.startsWith('goal:')) {
      neighbors.push(item);
      continue;
    }
    const goal = active.find((g) => c.key === 'goal:' + g.id && sameDestination(g, c));
    if (goal && c.kind === 'dependency') anchors.set(item, goal);
  }
  const links = new Map(anchors);
  if (!verified) anchors.clear();
  for (const item of neighbors) {
    if (item.candidate.kind === 'commitment') continue;
    const goal = resolveItem(item, active, anchors);
    if (goal) links.set(item, goal);
  }
  const bridges = bridgeGoals(links, new Set(anchors.values()));
  for (const item of neighbors) {
    if (item.candidate.kind !== 'commitment') continue;
    const goal = resolveItem(item, active, anchors, bridges);
    if (goal) links.set(item, goal);
  }
  for (const item of items) {
    const goal = active.find(
      (g) => item.candidate.key === 'goal:plan:' + g.id && sameDestination(g, item.candidate),
    );
    if (goal && sameDestination(item.row, item.candidate) && item.candidate.kind === 'recommendation')
      links.set(item, goal);
  }
  if (verified) resolveNamedReferences(neighbors, links, active);
  return links;
}

// A confirmed commitment may name both a mail thread and a PR. Only accept a
// connector's exact source message, in the same scope and for a single goal.
// Newly resolved neighbors cannot act as further anchors.
function resolveNamedReferences(items: Match[], links: Map<Match, Goal>, goals: Goal[]) {
  const origins = items.filter(
    (m) => m.candidate.kind === 'commitment' && links.has(m) && m.row.state === 'active',
  );
  for (const m of items) {
    if (links.has(m) || !['dependency', 'follow_up'].includes(m.candidate.kind)) continue;
    if (!m.candidate.evidence.some((e) => /^(github|mail):/.test(e.source))) continue;
    const manual = (g: Goal) => g.links?.find((l) => l.fingerprint === m.row.fingerprint);
    if (goals.some((g) => manual(g)?.excluded === false)) continue;
    const matches = new Set(
      origins
        .filter(
          (o) =>
            o.row.userId === m.row.userId &&
            sameDestination(o.candidate, m.candidate) &&
            o.candidate.key === m.candidate.originatingCommitment &&
            o.candidate.evidence.some((e) =>
              m.candidate.evidence.some(
                (other) =>
                  other.source === e.source &&
                  other.observedAt === e.observedAt &&
                  e.excerpt === other.excerpt &&
                  messageKey(e) === messageKey(other),
              ),
            ),
        )
        .map((o) => links.get(o)!),
    );
    if (matches.size !== 1) continue;
    const [goal] = matches;
    if (!manual(goal)?.excluded) links.set(m, goal);
  }
}

/** Only combine routine alerts that have independently passed the worker's final eligibility checks. */
export function situationBatch(
  current: Match,
  others: Match[],
  goals: Goal[],
  context: Match[] = [],
  verified = true,
): Match[] | undefined {
  if (!goals.length || !pendingUpdate(current) || current.candidate.urgent) return;
  const inScope = (m: Match) =>
    m.row.userId === current.row.userId && sameDestination(current.candidate, m.candidate);
  const eligible = others.filter(
    (m) =>
      inScope(m) &&
      m.row.id !== current.row.id &&
      m.row.notified === null &&
      !m.candidate.urgent &&
      pendingUpdate(m),
  );
  // Seen anchors and dependencies still establish relationships. They must
  // never be added to the dispatch list or marked as notified a second time.
  const visible = new Map(context.filter(inScope).map((m) => [m.row.id, m]));
  for (const item of [current, ...eligible]) visible.set(item.row.id, item);
  const links = resolveSituations([...visible.values()], goals, verified);
  const goal = links.get(current);
  if (!goal) {
    if (links.size) return [current, ...eligible.filter((item) => !links.has(item)).slice(0, 4)];
    return;
  }
  const peers = eligible.filter((m) => links.get(m) === goal);
  const anchor = peers.find((m) => m.candidate.key === 'goal:' + goal.id);
  return [current, ...(anchor ? [anchor] : []), ...peers.filter((m) => m !== anchor)].slice(0, 12);
}
