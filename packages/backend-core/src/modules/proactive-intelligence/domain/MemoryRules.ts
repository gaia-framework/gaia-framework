import { day, iso, type Evidence, type Candidate, type Scope } from './Insight.js';
import { deadline, inWindow } from './CommitmentDate.js';
import { localTime } from './Timing.js';
import { scheduleChange } from '../../../core/domain/models/memories/CommitmentChange.js';
import { normalizeSchedule, scheduledEvent } from './ScheduledEvent.js';
import { routinePatterns } from './RoutinePattern.js';
import { conflictingFacts } from './ComparableFacts.js';
import { clockOnly } from './DateClarification.js';

export interface Statement {
  revised?: boolean;
  id: string;
  quote: string;
  observed: number;
  originalZone?: string | null;
  dayAnswer?: { messageId: string; quote: string; observed: number; date: string };
  basis: 'saved' | 'prospective' | 'procedure' | 'episode' | 'fact' | 'preference';
  check?: string;
  precedingSpeech?: Pick<Statement, 'quote' | 'messageId' | 'observed'>;
  checkSource?: Pick<Statement, 'conversationId' | 'messageId' | 'observed'>;
  conversationId?: string;
  messageId?: string;
}

function evidence(s: Statement): Evidence {
  return {
    source: s.basis === 'saved' ? 'memory' : 'learned',
    label: s.basis === 'saved' ? 'Saved memory' : 'Conversation evidence',
    excerpt: s.quote.slice(0, 1200),
    observedAt: iso(s.observed),
    ...(s.conversationId ? { conversationId: s.conversationId } : {}),
    ...(s.messageId ? { messageId: s.messageId } : {}),
  };
}

const closedOrNegated =
  /\b(?:cancel(?:led|ed)?|done(?!\s+by\b)|already|finished|completed|won['’]t|not|never|don['’]t)\b/i;
const uncertain = /\b(?:possibly|maybe|would|might|could|should|guess|try to|attempt to|perhaps|probably)\b/i;
const conditional =
  /\b(?:if|unless|or|but|as long as|assuming|provided|subject to|pending|depending on|contingent on|on condition)\b/i;
const reported = /\b(?:asked|said|example|hypothetical|hypothetically)\b|\?/i;
const amendment =
  /\b(?:scratch that|instead|no longer|changed my mind|rescheduled|disregard|ignore|was wrong|actually|took over|called off|put on hold)\b/i;
const imprecise =
  /\b(?:days?|weeks?|months?|years?) (?:from|after|before)\b|\b(?:give or take|some time|around|roughly|approximately|tentative)\b/i;

function unsuitableTiming(quote: string) {
  // Only the fixed idiom has a defined calendar offset. Keep relative
  // arithmetic such as "two days after tomorrow" out of automatic timing.
  return imprecise.test(quote.replace(/\bthe day after tomorrow\b/gi, 'tomorrow'));
}
const withdrawn =
  /\b(?:postponed|delayed|moved|reassigned|unconfirmed|in doubt|tentatively|tentative|ruled out|off the calendar|is off|no need|scrapped|skipped|can['’]t|won['’]t|haven['’]t|isn['’]t|wasn['’]t|fell through|may be|might be|whether|usually)\b/i;
const excluded = [closedOrNegated, uncertain, conditional, reported, amendment, withdrawn];
const personalPromise =
  /^(?:i['’]ve got to|i promised (?:\p{L}+ ){1,3}i['’]d|i (?:gave my word|promise) (?:that )?i(?:['’]ll| will))\s/iu;
// Keep informal assurances anchored to the owner. Never match "count on
// someone", a quoted assurance, a tentative offer or a responsibility alone.
const personalAssurance =
  /^(?:(?:you can )?count on me to|i(?:['’]m| am) on the hook to) (?!be able to\b|possibly\b|maybe\b|hope\b|try\b|consider\b|think\b|decide whether\b)\p{L}+/iu;
const explicitCommitment =
  /^(?:i (?:will|have agreed to|am committed to|have undertaken to|am obliged to|personally will|commit to|agreed to|plan to|need to|intend to|promise to|promised to|must|am going to|have to|have promised to|have committed to)|i['’]ll|i['’]ve (?:promised|committed) to|my (?:deadline|plan is) to)\s/i;
const plannedActivity =
  /^i(?:['’]m| am) (?:booked to|scheduled to|required to|due to|responsible for|going to|taking|dropping|returning|bringing|making|meeting|delivering|sending|collecting|picking up)\s/i;
// Strip only a leading schedule when identifying the owner. The deadline
// parser still validates the original date, time, zone and any conflict.
const leadingDay =
  /^(?:today|(?:the )?day after tomorrow|tomorrow|on (?:\d{4}-\d\d-\d\d|\d{1,2}(?:st|nd|rd|th)? [a-z]+,? \d{4}|[a-z]+ \d{1,2}(?:st|nd|rd|th)?,? \d{4}))[, ]+/i;
const leadingClock = /^(?:at|by) \d{1,2}(?::\d\d)?(?:\s*[ap]m)?(?:\s*UTC)?[, ]+/i;

function afterSchedule(text: string) {
  return text.replace(leadingDay, '').replace(leadingClock, '').replace(leadingDay, '').trim();
}

function ownerPledge(clause: string) {
  return (
    explicitCommitment.test(clause) ||
    plannedActivity.test(clause) ||
    personalPromise.test(clause) ||
    personalAssurance.test(clause)
  );
}
const unresolvedDate =
  /\b(?:tomorrow|today|tonight|this (?:morning|afternoon|evening)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next|by|before|due|january|february|march|april|may|june|july|august|september|october|november|december)\b|\d{1,4}[./-]\d/i;

// A date belongs to the pledge itself. Discard ambiguous context, examples,
// amendments and earlier promises rather than merging two sentences.
function neutralIntroduction(text: string) {
  const reporting = /\b(?:asked|said|suppose|saying|quote|example|text|hypothetical|hypothetically)\b/i;
  const introduction = text.replace(/^I said (?:yes|no)\b/i, 'I responded');
  return (
    !reporting.test(introduction) &&
    !unresolvedDate.test(text) &&
    !/\d|[?:"“”]/.test(text) &&
    !ownerPledge(text) &&
    !scheduledEvent(text)
  );
}

// This sentence supplies a repository reference, never the deadline. Keep
// the full original quote as evidence for the independent connector check.
const blocker =
  /^(?:pr|pull request)\s*#[1-9]\d{0,8} (?:in|of|for) [\w-]+\/[\w.-]+ is (?:the |a )?blocker[.!]?$/i;

function singlePledge(quote: string) {
  const parts = quote.split(/[.!]\s+/);
  if (parts.length === 1) return quote;
  if (parts.length !== 2) return;
  if (neutralIntroduction(parts[0])) return parts[1];
  if (blocker.test(parts[1]) && !/#\d|\/pull\/\d/i.test(parts[0])) return parts[0];
  // Only allow a short, affirmative logistical aside after the statement.
  if (/^(?:i have|i['’]ve got|we have) (?:the|my|our) [\p{L}-]+[.!]?$/iu.test(parts[1])) return parts[0];
}

function pledgeSpan(s: Statement) {
  if (s.basis !== 'prospective' && s.basis !== 'saved') return;
  if (s.revised && s.basis === 'prospective' && scheduleChange(s.quote)?.state === 'open')
    return { pledge: s.quote, datedOnly: true };
  const quote = s.quote
    .replace(/\s+/g, ' ')
    .replace(/\b([ap])\.m\./gi, '$1m')
    .replace(/\b(Dr|Mr|Mrs|Ms|Prof)\. (?=\p{L})/giu, '$1 ')
    .trim();
  const original = singlePledge(quote);
  if (
    !original ||
    unsuitableTiming(quote) ||
    excluded.some((pattern) => pattern.test(pattern === reported ? original : quote))
  )
    return;
  const pledge = normalizeSchedule(
    original.replace(/^(?:ok(?:ay)?|yes|sure|as promised|as agreed),\s+/i, ''),
  );
  const clause = afterSchedule(pledge.replace(/^(?:quick )?update\s*(?:[—–:-])\s*/i, ''));
  if (ownerPledge(clause)) return { pledge, datedOnly: false };
  if (scheduledEvent(clause)) return { pledge, datedOnly: true };
}

export function undatedClock(input: string) {
  const text = clockOnly(input);
  if (!text) return;
  return pledgeSpan({ id: '', basis: 'prospective', observed: 0, quote: text })?.pledge;
}

function reviewTiming(s: Statement, now: number, zone: string) {
  const original = s.originalZone === undefined ? zone : s.originalZone;
  // Undated pledges can be reviewed by age without inferring a historical local clock.
  const neutral = original === null && !unresolvedDate.test(s.quote) && !/\d/.test(s.quote);
  const timing = deadline(s.quote, s.observed, neutral ? 'UTC' : original);
  if (!timing) return;
  const { date, instant } = timing;
  if (instant !== undefined && instant <= now) return;
  if (date ? !inWindow(date, now, timing.zone) : unresolvedDate.test(s.quote) || now - s.observed < 2 * day)
    return;
  return timing;
}

function commitmentEvidence(s: Statement) {
  if (s.dayAnswer)
    return [evidence(s), { ...evidence({ ...s, ...s.dayAnswer }), label: 'Your answer to “Which day?”' }];
  const first = s.precedingSpeech;
  if (!first) return [evidence(s)];
  const remainder = s.quote.slice(first.quote.length).trim();
  return [evidence({ ...s, ...first }), evidence({ ...s, quote: remainder })];
}

function commitmentReason(timing: NonNullable<ReturnType<typeof reviewTiming>>, now: number) {
  const { date, instant, zone } = timing;
  if (instant !== undefined)
    return 'The time you gave is approaching (' + zone + '). Check whether this still needs attention.';
  if (!date) return 'This commitment is still marked open. Its completion has not been verified.';
  if (date < localTime(now, zone).date)
    return 'This date has passed in ' + zone + '. Does this still need attention?';
  return 'Date interpreted in ' + zone + '. No exact time was confirmed.';
}

function commitment(s: Statement, scope: Scope, now: number, zone: string): Candidate | undefined {
  if (s.basis !== 'prospective' && s.basis !== 'saved') return;
  const resolved = undatedClock(s.quote);
  if (resolved && !s.dayAnswer) return;
  const span =
    resolved && s.dayAnswer ? { pledge: resolved + ' ' + s.dayAnswer.date, datedOnly: true } : pledgeSpan(s);
  if (!span) return;
  const timing = reviewTiming({ ...s, quote: span.pledge }, now, zone);
  if (!timing || (span.datedOnly && !timing.date)) return;
  const { date, instant } = timing;
  const urgent = instant !== undefined && instant - now <= 1800000;
  const expiresAt = iso(instant ?? (date ? Date.parse(date) + 5 * day : s.observed + 14 * day));
  const title = date ? 'Commitment for ' + date : 'An open commitment';
  return {
    ...scope,
    key: 'memory:' + s.id,
    kind: 'commitment',
    title,
    ...(instant !== undefined ? { confirmedDueAt: iso(instant) } : {}),
    summary: s.dayAnswer
      ? s.quote + ' You confirmed ' + s.dayAnswer.date + ' (' + timing.zone + ').'
      : s.quote,
    why: commitmentReason(timing, now),
    classification: 'supported',
    urgent,
    verifiedAt: iso(now),
    expiresAt,
    evidence: commitmentEvidence(s),
    actions: ['draft', 'investigate'],
  };
}

function patterns(records: Statement[], scope: Scope, now: number) {
  const items: Candidate[] = [];
  for (const [key, group] of routinePatterns(records, now)) {
    const multiple = key.includes(' then ');
    items.push({
      ...scope,
      key: 'routine:' + key,
      kind: 'automation',
      title: multiple ? 'A recurring sequence' : 'A recurring step',
      summary: multiple
        ? 'You described the same steps in the same order on three different days.'
        : 'You described the same step on three different days.',
      why: 'Would a reusable workflow help?',
      classification: 'suggestion',
      urgent: false,
      verifiedAt: iso(now),
      expiresAt: iso(group[0].observed + 7 * day),
      evidence: group.map(evidence),
      actions: ['draft'],
    });
  }
  return items;
}

function contradictions(records: Statement[], scope: Scope, now: number) {
  return conflictingFacts(records, now).map<Candidate>(({ subject, first, second }) => ({
    ...scope,
    key: 'fact:' + subject,
    kind: 'conflict',
    title: 'Which ' + subject + ' applies now?',
    summary: 'Two recent statements give different values for your ' + subject + '.',
    why: 'Check both excerpts before relying on either value.',
    classification: 'suggestion',
    urgent: false,
    verifiedAt: iso(now),
    expiresAt: iso(second.observed + 7 * day),
    evidence: [evidence(first), evidence(second)],
    actions: ['investigate'],
  }));
}

function reviewedProcedures(records: Statement[], scope: Scope, now: number): Candidate[] {
  return records
    .filter(
      (s) =>
        s.basis === 'procedure' &&
        s.check?.trim() &&
        s.observed > now - 7 * day &&
        s.observed <= now &&
        (!s.checkSource || s.checkSource.observed <= now),
    )
    .map((s) => ({
      ...scope,
      key: 'procedure:' + s.id,
      kind: 'automation',
      title: 'A verified procedure to reuse',
      summary: s.quote,
      why: 'You recorded a successful check. Review the steps before making a reusable workflow.',
      classification: 'supported',
      urgent: false,
      verifiedAt: iso(now),
      expiresAt: iso(s.observed + 7 * day),
      evidence: [
        evidence(s),
        { ...evidence({ ...s, ...s.checkSource, quote: s.check! }), label: 'Success check' },
      ],
      actions: ['draft'],
    }));
}

export function memoryRules(records: Statement[], scope: Scope, now: number, zone: string) {
  const result = new Map<string, Candidate>();
  for (const s of records) {
    const c = commitment(s, scope, now, zone);
    if (!c) continue;
    const id = s.quote.trim().toLowerCase() + (s.dayAnswer?.date ?? '');
    if (result.has(id)) continue;
    const procedure = records.find((r) => r.basis === 'procedure' && r.quote === s.quote);
    if (procedure) c.evidence.push(evidence(procedure));
    result.set(id, c);
  }
  return [
    ...result.values(),
    ...contradictions(records, scope, now),
    ...patterns(records, scope, now),
    ...reviewedProcedures(records, scope, now),
  ];
}
