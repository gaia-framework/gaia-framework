import { z } from 'zod';

// Working memory is the Run's checkpointed context. Only the other five types outlive it.
import { scheduleChange, scheduledSubject } from './CommitmentChange.js';
export const durableKinds = ['episodic', 'semantic', 'procedural', 'prospective', 'user_model'] as const;
export const claimStates = [
  'reported',
  'verified',
  'open',
  'completed',
  'cancelled',
  'stated',
  'observed',
  'uncertain',
] as const;
export const supportSchema = z
  .object({
    messageId: z.uuid(),
    quote: z.string().trim().min(1).max(1200),
    role: z.enum(['step', 'failure', 'success_check', 'context', 'outcome']),
  })
  .strict();
export type MemorySupport = z.infer<typeof supportSchema>;
export const proposal = z
  .object({
    kind: z.enum(durableKinds),
    quote: z.string().trim().min(1).max(1200),
    state: z.enum(claimStates),
    replaceSavedId: z.uuid().nullable().optional(),
    support: z.array(supportSchema).max(6).optional(),
    verification: z.string().max(1200),
    previousId: z.uuid().nullable(),
  })
  .strict();
export const proposals = z.object({ items: z.array(proposal).max(12) }).strict();
export type MemoryClaim = z.infer<typeof proposal>;
export type MemoryActionKind = 'reminder' | 'watcher' | 'workflow_draft';
export interface MemoryActionLink {
  kind: MemoryActionKind;
  resourceId: string;
  status: 'requested' | 'created';
  deliveryStatus?: string;
  deliveryReceipt?: { id: string; status: string; at: string };
  executionReceipt?: { id: string; status: string; at: string };
}
export interface LearnedMemory extends Omit<MemoryClaim, 'support'> {
  support?: {
    messageId: string;
    quote: string;
    role: MemorySupport['role'] | 'corroboration';
    conversationId?: string;
    observedAt?: number;
  }[];
  id: string;
  actions?: MemoryActionLink[];
  basis: 'owner_statement' | 'owner_correction';
  pinned: boolean;
  conversationId: string;
  messageId: string;
  projectId: string | null;
  observedAt: number;
  recordedAt?: number;
  temporalReference?: string;
  supersededAt: number | null;
}
export interface MemoryEvidence {
  messageId: string;
  conversationId: string;
  userId: string;
  projectId: string | null;
  text: string;
  token: string;
  observedAt: number;
  prior: LearnedMemory[];
  saved: { id: string; content: string; contentHash: string; version: number }[];
  // Only consecutive finalized caller entries in the same voice session qualify.
  precedingCallerId?: string;
  sources: { messageId: string; conversationId: string; observedAt?: number; text: string }[];
}

// Reject excerpts which omit the preceding negation, attribution or uncertainty in a sentence.
function preservesQualification(source: string, quote: string): boolean {
  if (!quote || !source.includes(quote)) return false;
  const preceding =
    source
      .slice(0, source.indexOf(quote))
      .split(/[.!?;\n。！？]/u)
      .pop() ?? '';
  return !/\b(?:not|never|if|maybe|might|could|would|suppose|supposedly|said|says|think|unsure)\b|n['’]t\b/iu.test(
    preceding,
  );
}
// A grounded sentence can still describe a failed attempt, a plan or another speaker.
function unconfirmedOutcome(text: string) {
  return /\b(?:if|unless|maybe|might|perhaps|possibly|hypothetically|would|could|should|will|plan(?:ning)? to|hope to|going to|yet to|unable to|not|never|failed|unsuccessful|unverified|remains? broken|still (?:jams?|breaks?|times? out|fails?|errors?)|errors? (?:persist|persisted)|timed out)\b|n['’]t\b/iu.test(
    text,
  );
}

const responseCommand = /^(?:please\s+)?(?:just\s+)?(?:say|acknowledge|reply|answer|repeat|respond)\b/iu;
const replyClause =
  /(?:[.,!;]\s*|\bplease\s+)(?:please\s+)?(?:just\s+)?(?:say|acknowledge|reply|answer|repeat|respond)\b/iu;
const promise = /^(?:I (?:will|promise to|am going to)|I['’]ll)\s/iu;
const durablePreference =
  /\b(?:prefer(?:ence|s)?|usually|always|generally|typically|every time|from now on|by default|my favorite|I (?:like|love|dislike|hate|favor|avoid))\b/iu;

function singleReplyInstruction(text: string, item: MemoryClaim): boolean {
  if (item.kind === 'prospective') {
    return (
      responseCommand.test(item.quote) ||
      (item.state === 'open' && /\b(?:a|an|the|my|our|your|to|for|with|and|of)$/iu.test(item.quote))
    );
  }
  if (item.kind !== 'user_model') return false;
  // A model may quote only the affirmation between the promise and reply request.
  // Validate that fragment in context and allow a distinct durable preference.
  if (durablePreference.test(item.quote)) return false;
  if (
    /^(?:this|that)(?: is|['’]s) (?:a |the |my )?(?:firm )?(?:promise|commitment)[.! ]*$/iu.test(item.quote)
  )
    return true;
  if (promise.test(text.trim()) && replyClause.test(text)) return true;
  const scoped = /\b(?:just|this|that|once|now|one sentence)\b/iu.test(item.quote);
  return scoped && (responseCommand.test(item.quote) || replyClause.test(item.quote));
}

// A day by itself can support a preceding commitment. It cannot stand alone
// as a new memory, or replace a prior memory, even if extraction proposes one.
const dayOnly = /^(?:today|tomorrow|\d{4}-\d\d-\d\d)$/iu;
const monthName =
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/iu;
const writtenDay = /^(?:\d{1,2}(?:st|nd|rd|th)? [a-z]+|[a-z]+ \d{1,2}(?:st|nd|rd|th)?),? \d{4}$/iu;

function standaloneDay(quote: string) {
  const text = quote
    .trim()
    .replace(/^(?:i mean |on |it['’]s )/iu, '')
    .replace(/[.!]$/u, '');
  return dayOnly.test(text) || (monthName.test(text) && writtenDay.test(text));
}

export function validateClaims(
  text: string,
  output: unknown,
  sources: MemoryEvidence['sources'] = [],
): MemoryClaim[] {
  const items = proposals.parse(output).items;
  const states: Record<MemoryClaim['kind'], readonly MemoryClaim['state'][]> = {
    episodic: ['reported'],
    semantic: ['reported', 'uncertain'],
    user_model: ['stated', 'observed', 'uncertain'],
    procedural: ['verified'],
    prospective: ['open', 'completed', 'cancelled'],
  };
  const seen = new Set<string>();
  return items.filter((item) => {
    // Commands that ask GAIA to recall, save or erase a record are not independent observations.
    if (
      /\?\s*$/u.test(item.quote) ||
      /^(?:please\s+)?(?:remember\b|forget\b|(?:use|call|invoke)\s+(?:the\s+)?(?:create_memory|query_memory|search_memories|update_memory|delete_memory|review[ _]situations|list[ _]insights|show[ _]insight|get[ _]insight[ _]briefing|start[ _]situation|track[ _]situation[ _]update)\b)/iu.test(
        item.quote,
      )
    )
      return false;
    if (
      item.kind !== 'episodic' &&
      /(?:\b(?:someone|they|he|she|the assistant|a colleague|my colleague) (?:said|says|claimed|thinks)\b|\baccording to\b)/iu.test(
        item.quote,
      )
    )
      return false;
    if (
      item.kind === 'semantic' &&
      item.state === 'reported' &&
      /\b(?:will|plans? to|planning to|going to|we may|we could)\b/iu.test(item.quote)
    )
      return false;
    // Speech recognition can join an owner statement and a one-off reply request.
    if (singleReplyInstruction(text, item)) return false;
    if (standaloneDay(item.quote)) return false;
    const uncertain =
      /\b(?:if|maybe|possibly|perhaps|might|unsure|unconfirmed|hypothetically|not sure|I think|I suspect)\b/iu.test(
        item.quote,
      );
    if (item.state === 'uncertain' && (!uncertain || !(item.previousId || item.replaceSavedId))) return false;
    if ((item.kind === 'semantic' || item.kind === 'user_model') && uncertain && item.state !== 'uncertain')
      return false;
    if (
      (item.kind === 'procedural' && unconfirmedOutcome(item.verification)) ||
      (item.kind === 'prospective' &&
        ['completed', 'cancelled'].includes(item.state) &&
        unconfirmedOutcome(item.quote))
    )
      return false;
    if (
      item.kind === 'procedural' &&
      /^(?:the |this )?(?:run|workflow|reminder|notification) (?:was )?(?:completed|finished|sent|delivered|succeeded)[.!]?$/iu.test(
        item.verification.trim(),
      )
    )
      return false;
    if (
      item.kind === 'prospective' &&
      item.state === 'open' &&
      /\b(?:if|unless|maybe|supposed to|I (?:won['’]t|will not|do not plan to|don['’]t intend to|never agreed to))\b/iu.test(
        item.quote,
      )
    )
      return false;
    if (!states[item.kind].includes(item.state) || !preservesQualification(text, item.quote)) return false;
    if (
      item.state !== 'uncertain' &&
      (item.kind === 'procedural' || item.kind === 'prospective' || item.kind === 'user_model') &&
      /(?:\b(?:might|hypothetically|perhaps|possibly)\b|\?\s*$)/iu.test(item.quote)
    )
      return false;
    if (
      item.kind === 'prospective' &&
      item.state === 'completed' &&
      /\b(?:remind(?:er|ed)?|notifi(?:ed|cation))\b/iu.test(item.quote) &&
      !/\b(?:finished|completed|checked|verified)\b/iu.test(item.quote)
    )
      return false;
    if (
      item.support?.some(
        (link) =>
          !sources.some(
            (src) => src.messageId === link.messageId && preservesQualification(src.text, link.quote),
          ),
      )
    )
      return false;
    if (
      item.kind === 'procedural' &&
      /\b(?:failed|unsuccessful|unverified|unable|not (?:yet )?(?:working|verified|successful|fixed|passing)|still (?:broken|failing))\b/iu.test(
        item.verification,
      )
    )
      return false;
    if (item.kind === 'procedural') {
      const explicit = (s: string) =>
        new Set(s.toLowerCase().match(/\b(?:staging|production|development|testing)\b/gu) ?? []);
      const anchor = explicit(item.quote + ' ' + item.verification);
      const check = explicit(item.verification),
        step = explicit(item.quote);
      if (check.size && step.size && ![...step].some((x) => check.has(x))) return false;
      if (
        item.support?.some((s) => {
          const env = explicit(s.quote);
          return anchor.size && env.size && ![...env].some((x) => anchor.has(x));
        })
      )
        return false;
    }
    if (
      item.kind === 'procedural' &&
      item.quote === item.verification &&
      (!/\b(?:verified|confirmed|tested|passed|successfully|succeeded|working|now works|fixed)\b/iu.test(
        item.verification,
      ) ||
        item.support?.some((link) => link.role === 'step' && unconfirmedOutcome(link.quote)))
    )
      return false;
    const verified =
      preservesQualification(text, item.verification) ||
      !!item.support?.some((link) => link.role === 'success_check' && link.quote === item.verification);
    if (
      item.kind === 'procedural'
        ? !item.verification.trim() ||
          !verified ||
          (item.verification === item.quote && !item.support?.some((link) => link.role === 'step'))
        : item.verification !== ''
    )
      return false;
    const key = JSON.stringify([item.kind, item.quote, item.state]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export function sameMemoryEnvironment(left: string, right: string) {
  const scope = (s: string) =>
    [...new Set(s.toLowerCase().match(/\b(staging|production|development|testing)\b/g) ?? [])]
      .sort((a, b) => a.localeCompare(b))
      .join(',');
  return scope(left) === scope(right);
}
// Similarity only nominates a comparison. Require an identifiable subject before changing an existing assertion.
export function sharesMemorySubject(left: string, right: string): boolean {
  const ignored = new Set(
    'the this that these those only new now then last next user users from into about after before with again still today tomorrow yesterday already runs run running changed moved production staging development testing prefer prefers preferred chose choose selected completed cancelled verified check checked will have has had was were did like dislike always never uses use using currently'.split(
      ' ',
    ),
  );
  const tokens = (s: string) =>
    new Set(
      (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
        .filter((t) => t.length > 2 && !ignored.has(t))
        .map((t) => t.replace(/s$/u, '')),
    );
  const a = tokens(left),
    b = tokens(right);
  if ([...a].some((t) => b.has(t))) return true;
  const hosting = /\b(?:hosted|hosting|runs? on|cloud provider|azure|gcp|aws|private hardware)\b/iu;
  return (
    hosting.test(left) &&
    hosting.test(right) &&
    /\b(?:production|staging|development|testing)\b/iu.test(left) &&
    sameMemoryEnvironment(left, right)
  );
}
export function mayReplace(prior: LearnedMemory, item: MemoryClaim, time: number): boolean {
  if (prior.pinned || prior.basis === 'owner_correction') return false;
  if (prior.kind !== item.kind || prior.observedAt > time || prior.supersededAt !== null) return false;
  if (item.state === 'observed') {
    const explicitlySeparate = /\b(?:again|another time|second time|separate occasion)\b/iu.test(item.quote);
    const newDay = Math.floor(time / 86400000) > Math.floor(prior.observedAt / 86400000);
    if (
      !explicitlySeparate &&
      (!newDay ||
        (prior.quote === item.quote && !/\b(?:today|yesterday|this morning|tonight)\b/iu.test(item.quote)))
    )
      return false;
  }
  if (
    item.state === 'observed' &&
    /\b(?:not|never|instead|avoided|dislike)\b|n['’]t\b/iu.test(prior.quote) !==
      /\b(?:not|never|instead|avoided|dislike)\b|n['’]t\b/iu.test(item.quote)
  )
    return false;
  return sameMemoryEnvironment(prior.quote, item.quote) && sharesMemorySubject(prior.quote, item.quote);
}

// A literal first-person completion may be one sentence in a longer update. A model omission
// must not keep an exact, unique commitment open. Equality here includes the action and subject.
export function commitmentSubject(text: string): string | null {
  const ignore = new Set(
    'i the a an my this that it have had now today tomorrow yesterday already will need to must am going just finished completed cancelled canceled'.split(
      ' ',
    ),
  );
  const terms = [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
        .filter((w) => !ignore.has(w))
        .map((w) =>
          {
          if (w === 'checking' || w === 'checked') {
            return 'check';
          }
          if (w.length > 3) {
            return w.replace(/s$/u, '');
          }
          return w;
        },
        ),
    ),
  ].sort((a, b) => a.localeCompare(b));
  return terms.length >= 2 && terms.length <= 16 ? terms.join(' ') : null;
}
export function explicitOutcome(quote: string): 'completed' | 'cancelled' | null {
  if (
    unconfirmedOutcome(quote) ||
    /[?"“”]|\b(?:reminder|notified|notification|but|except|partially|only|part of)\b/iu.test(quote)
  )
    return null;
  const verb = quote
    .match(/^I (?:have |just )?(completed|finished|cancelled|canceled)\s+/iu)?.[1]
    .toLowerCase();
  if (!verb) {
    return null;
  }
  if (verb.startsWith('cancel')) {
    return 'cancelled';
  }
  return 'completed';
}
export function includeExplicitOutcomes(e: MemoryEvidence, claims: MemoryClaim[]): MemoryClaim[] {
  const change = scheduleChange(e.text);
  if (change) {
    const keep = claims.filter((c) => c.kind !== 'prospective');
    const matches = e.prior.filter(
      (p) =>
        p.kind === 'prospective' &&
        p.state === 'open' &&
        p.supersededAt === null &&
        scheduledSubject(p.quote) === change.subject,
    );
    if (matches.length !== 1) return keep;
    const claim: MemoryClaim = {
      kind: 'prospective',
      state: change.state,
      quote: e.text.trim(),
      verification: '',
      previousId: matches[0].id,
    };
    return mayReplace(matches[0], claim, e.observedAt) ? [claim, ...keep].slice(0, 12) : keep;
  }
  let result = claims;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(e.text)) {
    const quote = segment.trim(),
      state = explicitOutcome(quote),
      key = commitmentSubject(quote);
    if (!state || !key || quote.length > 1200) continue;
    const candidates = e.prior.filter(
      (p) =>
        p.kind === 'prospective' &&
        p.state === 'open' &&
        p.supersededAt === null &&
        commitmentSubject(p.quote) === key,
    );
    if (!candidates.length) continue;
    result = result.filter((c) => !(c.kind === 'prospective' && c.quote === quote));
    const item: MemoryClaim = {
      kind: 'prospective',
      state,
      quote,
      verification: '',
      previousId: candidates[0].id,
    };
    if (candidates.length === 1 && mayReplace(candidates[0], item, e.observedAt)) result = [item, ...result];
  }
  return result.slice(0, 12);
}

/** Preserve the source's calendar wording. A timezone-free relative date is never converted to a deadline. */
export function temporalReference(quote: string): string | undefined {
  return quote.match(
    /\b(?:\d{4}-\d{2}-\d{2}|yesterday|today|tomorrow|(?:last|next|this) (?:week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/iu,
  )?.[0];
}
