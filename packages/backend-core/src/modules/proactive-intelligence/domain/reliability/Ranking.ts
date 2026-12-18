import { day, sameDestination, type Candidate, type Category, type Preferences } from '../Insight.js';
import { activeRelease, weight, type Continuity, type Signal } from '../continuity/Continuity.js';
import { priority, type Alert } from './Policy.js';

// Only fold known inflections. Stemming arbitrary names can turn "released" into
// "release" or conflate two projects. A category never supplies a missing qualifier.
const aliases = new Map<string, string>();
for (const group of [
  'failure failures fail fails failed failing',
  'blocker blockers block blocks blocked blocking',
  'production prod',
  'dependency dependencies',
  'release releases',
  'pr prs',
  'task tasks',
  'build builds',
  'check checks',
  'watcher watchers',
  'deadline deadlines',
  'commitment commitments',
  'reminder reminders',
  'promise promises',
  'meeting meetings',
  'followup followups',
  'email emails',
  'reply replies',
  'device devices',
  'automation automations',
  'conflict conflicts',
  'trend trends',
  'recommendation recommendations',
  'deployment deployments',
  'incident incidents',
]) {
  const [term, ...variants] = group.split(' ');
  for (const variant of variants) aliases.set(variant, term);
}

function words(text: string) {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\bpull[ _-]+requests?\b/g, 'pr')
    .replace(/\bfollow[ _-]+ups?\b/g, 'followup');
  return (normalized.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => aliases.get(word) ?? word);
}

const filler = new Set(
  words('I my we our please always prioritize prioritise prefer priority give to the for a an on first'),
);
const negative =
  /\b(?:not|no|non|avoid|ignore|never|except|unless|if|less|stop|fewer|cannot|without|exclude|skip|deprioriti[sz]e)\b|n['’]t\b/i;
const inactive =
  /\b(?:resolved|fixed|cleared|recovered|unblocked|healthy|normal|unaffected|succeeded|passed|merged|released|cancelled|canceled|previously|historical)\b/i;
const comparison = /\b(?:over|above|before|rather than|instead of|ahead of)\b/i;
const clauses = /[.,;!?\n]|\b(?:but|whereas|while|however)\b/i;
const blockedDependency = /^Dependency (?:check failed|status failed|has merge conflicts|needs changes)\b/i;
const doneDependency = /^Dependency (?:merged|checks and review passed)\b/i;
const plainFailure = /^(?:(?:scheduled )?task|watcher checks?|build|deployment|check) failed$|^failure$/i;
const matchingKinds: Partial<Record<Category, string[]>> = {
  commitment: ['commitment', 'deadline', 'promise'],
  follow_up: ['followup'],
};

type Topic = Pick<Candidate, 'kind' | 'title' | 'summary' | 'classification' | 'historical' | 'evidence'>;

function positiveFragments(c: Topic) {
  // A slug appended to a generated GitHub status names a repository, not a
  // release. Don't assemble a match from facts in different clauses either.
  const title = c.kind === 'dependency' ? c.title.split(' · ', 1)[0] : c.title;
  return [title, c.summary, c.evidence[0]?.label ?? '']
    .flatMap((text) => text.normalize('NFKC').split(clauses))
    .filter((fragment) => !negative.test(fragment))
    .map((fragment) => ({ tokens: new Set(words(fragment)), active: !inactive.test(fragment) }));
}

function allowsIncident(c: Topic) {
  if (!['failure', 'dependency', 'conflict', 'device', 'automation'].includes(c.kind)) return false;
  if (c.kind === 'dependency' && doneDependency.test(c.title)) return false;
  return !negative.test(c.title) && !inactive.test(c.title);
}

function impliedTopics(c: Topic) {
  const implied = new Set(matchingKinds[c.kind] ?? [c.kind]);
  // A generic watcher status can be qualified by the watcher's name. For
  // a specific failure, keep both qualifier and failure in the same clause.
  if (c.kind === 'failure' && !plainFailure.test(c.title) && words(c.title).includes('failure')) {
    implied.delete('failure');
  }
  // A linked PR's summary identifies the commitment. Only a current verified
  // blocking status can supply the missing blocker for that commitment.
  if (c.kind === 'dependency' && c.classification === 'verified' && blockedDependency.test(c.title)) {
    implied.add('blocker');
  }
  return implied;
}

const topics = new Set(
  words('failure blocker deadline commitment meeting dependency followup device automation conflict'),
);

function alternatives(primary: string) {
  // Split conjunctions between independent topics only. Never turn
  // "production and staging failures" into the unqualified "production".
  return primary.split(/[,;]/).flatMap((part) => {
    const groups = part.split(/\band\b/i).map((group) => words(group).filter((word) => !filler.has(word)));
    return groups.every((group) => group.some((word) => topics.has(word))) ? groups : [groups.flat()];
  });
}

function phraseMatcher(c: Topic) {
  const implied = impliedTopics(c);
  const fragments = positiveFragments(c);
  const active = allowsIncident(c) ? fragments.filter((fragment) => fragment.active) : [];

  function matchesTopic(terms: string[]) {
    if (!terms.length) return false;
    const incident = terms.includes('failure') || terms.includes('blocker');
    const evidence = incident ? active : fragments;
    if (incident && !evidence.length) return false;
    const required = terms.filter((term) => !implied.has(term));
    return !required.length || evidence.some(({ tokens }) => required.every((term) => tokens.has(term)));
  }

  return (phrase: string) => {
    const normalized = phrase.normalize('NFKC');
    if (negative.test(normalized) || c.classification === 'suggestion' || c.historical) return false;
    const [primary] = normalized.split(comparison, 1);
    return alternatives(primary).some(matchesTopic);
  };
}

export function matchesPhrase(phrase: string, c: Topic) {
  return phraseMatcher(c)(phrase);
}

export function priorityRank(
  p: Preferences,
  c: Candidate,
  state: Alert | undefined,
  learn: boolean,
  continuity?: Continuity,
) {
  const level = priority(p, c, state);
  if (level === 'critical') return c.urgent ? 1000 : 900;
  if (level === 'urgent') return 800;
  if (level === 'informational') return -1;

  const explicit = p.reliability?.priorities;
  const index = explicit?.length ? explicit.findIndex(phraseMatcher(c)) : -1;
  if (index >= 0) return 100 - index;
  if (learn && c.evidence.some((e) => e.label === 'Stated priority')) return 50;
  if (learn && p.reliability?.learnOutcomes) {
    if (
      continuity?.contextual?.some((t) => sameDestination(t, c) && t.kind === c.kind) &&
      activeRelease(continuity, c)
    )
      return 20;
    const rule = continuity?.tuning?.find((t) => sameDestination(t, c) && t.kind === c.kind);
    if (rule) return rule.raise ? 20 : -0.5;
  }
  return 0;
}

// One deliberate request for fewer interruptions must outweigh a routine
// verification bonus. Recent feedback wins when the user changes direction.
export function feedbackScore(
  c: Candidate,
  signals: Signal[],
  now: number,
  continuous: boolean,
  outcomes: boolean,
  behavior = false,
) {
  const ratings: Signal[] = [];
  let fewer = 0;
  for (const signal of signals) {
    if (signal.reason.startsWith('behavior_')) continue;
    const outcome = signal.reason.startsWith('outcome_');
    if (outcome ? !outcomes : !continuous) continue;
    const strength = weight(signal, c, now);
    if (!strength) continue;
    switch (signal.reason) {
      case 'fewer':
        fewer -= 2.6 + strength;
        break;
      case 'outcome_fewer':
        fewer -= 2.3 + 1.6 * strength;
        break;
      case 'outcome_useful':
      case 'outcome_missed':
      case 'inaccurate':
      case 'outcome_incorrect':
        ratings.push(signal);
        break;
      default:
        // Completion, report accuracy, timing and channel choices express no topic preference.
        break;
    }
  }
  if (fewer) return Math.max(-4, fewer);
  const total = supportedPreference(c, ratings, now);
  if (total || ratings.length || !behavior || c.urgent || c.historical || c.classification === 'suggestion')
    return Math.max(-4, Math.min(4, total));
  return behavioralScore(c, signals, now);
}

// Postponement concerns timing only. Completion before a reminder is useful
// for review but may mean the subject is particularly important to the owner.
// A wrong report can invalidate the evidence for a boost. Only an explicit
// preference or repeated independent behavior should suppress a whole topic.
function supportedPreference(c: Candidate, ratings: Signal[], now: number) {
  const unique = new Map(ratings.map((s) => [s.id, s]));
  const recent = [...unique.values()].sort((a, b) => b.at - a.at).slice(0, 8);
  const good = recent.filter((s) => s.reason === 'outcome_useful' || s.reason === 'outcome_missed');
  if (!good.length || good.length < recent.length * 0.75) return 0;
  const support = good.reduce((sum, signal) => sum + weight(signal, c, now), 0);
  const all = recent.reduce((sum, signal) => sum + weight(signal, c, now), 0);
  if (support < 0.15 || support < all * 0.67) return 0;
  return 3 * (2 * support - all);
}

function behavioralScore(c: Candidate, signals: Signal[], now: number) {
  const unique = new Map<string, Signal>();
  for (const s of signals) {
    if (!weight(s, c, now) || now - s.at >= 30 * day) continue;
    if (!s.reason.startsWith('behavior_')) continue;
    if (!unique.has(s.id)) unique.set(s.id, s);
  }
  const sample = [...unique.values()].sort((a, b) => b.at - a.at).slice(0, 5);
  if (sample.length < 3 || sample.some((s) => s.reason !== sample[0].reason)) return 0;
  const direction = sample[0].reason;
  if (direction !== 'behavior_investigated' && direction !== 'behavior_dismissed') return 0;
  const confidence = Math.min(1, sample.length / 4) * Math.exp(-(now - sample[0].at) / (14 * day));
  return direction === 'behavior_investigated' ? confidence : -confidence;
}
