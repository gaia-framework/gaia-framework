import type { Account } from '../Ports.js';
import { sameDestination, type Scope, type InsightSettings, type Category } from '../../domain/Insight.js';
import { emptyContinuity, type Tuning, type Signal } from '../../domain/continuity/Continuity.js';
import { visible, canInterrupt } from '../../domain/CategoryPolicy.js';
import { digest } from '../Selection.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

interface Suggestion {
  id: string;
  text: string;
  rule: Tuning;
  effect?: 'channels' | 'briefing';
  channel?: 'push';
  undo: boolean;
  evidence?: string;
  question?: boolean;
  contextual?: boolean;
  supportIds?: string[];
}
const topic = (k: string) => k.replaceAll('_', ' ');
const matches = (rule: Tuning, s: Scope & { kind: Category }) =>
  sameDestination(rule, s) && rule.kind === s.kind;

function canNotify(a: Account, config: InsightSettings, kind: Category) {
  return (
    config.deliveryEnabled !== false &&
    config.notificationsEnabled !== false &&
    config.dailyNotificationLimit > 0 &&
    a.settings.dailyLimit > 0 &&
    canInterrupt(config, kind)
  );
}

function direction(s: Signal) {
  switch (s.reason) {
    case 'outcome_missed':
    case 'outcome_useful':
      return 'raise';
    case 'outcome_fewer':
      return 'lower';
  }
}

function deliverySample(events: Signal[]) {
  const first = events[0];
  if (!first) return;
  const delayed = first.reason === 'behavior_snoozed';
  const count = delayed ? 3 : 2;
  const sample = events.slice(0, count);
  if (sample.length < count || sample.some((s) => s.reason !== first.reason || s.source !== first.source))
    return;
  return { reason: first.reason, supportIds: sample.map((s) => s.id) };
}

function deliveryAdvice(
  a: Account,
  scope: Scope,
  config: InsightSettings,
  events: Signal[],
  rule: Tuning,
): Suggestion[] {
  const choices = a.continuity;
  if (choices?.briefingTopics?.some((t) => matches(rule, t)))
    return [
      {
        id: digest(['undo-briefing', scope, rule.kind]),
        rule,
        effect: 'briefing',
        undo: true,
        text:
          'You chose to hold routine ' +
          topic(rule.kind) +
          ' updates for your briefing. Restore normal timing here?',
      },
    ];
  if (choices?.contextual?.some((t) => matches(rule, t))) return [];
  if (config.deliveryEnabled === false || !canInterrupt(config, rule.kind)) return [];
  const sample = deliverySample(events);
  if (!sample) return [];
  const { reason, supportIds } = sample;
  const id = digest(['delivery', scope, rule.kind, reason, a.settings.briefingTime, supportIds]);
  if (choices?.dismissed?.includes(id)) return [];
  return deliveryOffer(a, config, reason, { id, rule, undo: false, supportIds });
}

function deliveryOffer(
  a: Account,
  config: InsightSettings,
  reason: Signal['reason'],
  option: Omit<Suggestion, 'text'>,
): Suggestion[] {
  const p = a.settings;
  const { rule } = option;
  const label = topic(rule.kind);
  const delayed = reason === 'behavior_snoozed';
  if (delayed || reason === 'outcome_bad_timing') {
    if (!canNotify(a, config, rule.kind)) return [];
    const why = delayed
      ? 'You postponed three ' + label + ' updates.'
      : 'You marked two ' + label + ' updates as poorly timed.';
    if (p.briefingTime)
      return [
        {
          ...option,
          effect: 'briefing',
          text:
            why +
            ' Hold routine ' +
            label +
            ' updates here for your ' +
            p.briefingTime +
            ' briefing? Urgent alerts keep their timing.',
        },
      ];
    return [
      {
        ...option,
        effect: 'channels',
        text: why + ' Consider setting a daily briefing time. Your current delivery settings are unchanged.',
      },
    ];
  }
  if (
    reason === 'outcome_prefer_voice' &&
    config.voiceEnabled !== false &&
    !p.voice &&
    rule.kind === 'commitment'
  )
    return [
      {
        ...option,
        effect: 'channels',
        text: 'You preferred speech twice for commitments. Review spoken updates for eligible private calls. Voice stays off until you enable it.',
      },
    ];
  if (reason === 'outcome_prefer_push' && canNotify(a, config, rule.kind))
    return [
      {
        ...option,
        effect: 'channels',
        channel: 'push',
        text:
          'You preferred push twice for ' +
          label +
          ' updates. Review device notifications. Push stays off until you enable it.',
      },
    ];
  return [];
}

function clarification(
  scope: Scope,
  events: Signal[],
  rule: Tuning,
  contextual: boolean,
): Suggestion | undefined {
  const kind = rule.kind;
  // Timing describes the interruption, not whether the update was correct.
  const rated = events.filter((s) => direction(s) || s.reason === 'outcome_incorrect').slice(0, 8);
  if (rated.some((s) => direction(s) === 'lower')) return;
  const positives = rated.filter((s) => direction(s) === 'raise').length;
  if (positives < 2 || rated.length - positives < 2 || Math.abs(2 * positives - rated.length) > 2) return;
  // Stable across subsequent ratings, so dismissal is durable.
  const id = digest(['clarify', scope, kind, contextual]);
  return {
    id,
    rule: { ...rule, raise: true },
    undo: false,
    question: true,
    contextual,
    supportIds: rated.map((s) => s.id),
    evidence:
      positives +
      ' useful or missed and ' +
      (rated.length - positives) +
      ' inaccurate updates here. No preference was assumed.',
    text: contextual
      ? 'Prioritize ' +
        topic(kind) +
        ' updates during active release or npm goals and hold routine ones for your briefing at other times?'
      : 'Give routine ' + topic(kind) + ' updates higher priority here? You can leave ranking unchanged.',
  };
}

function rankingAdvice(scope: Scope, events: Signal[], rule: Tuning): Suggestion | undefined {
  const ratings = events.filter(
    (s) =>
      direction(s) ||
      s.reason === 'outcome_incorrect' ||
      s.reason === 'outcome_already_done' ||
      s.reason === 'outcome_bad_timing',
  );
  if (ratings.length < 2 || !direction(ratings[0]) || direction(ratings[0]) !== direction(ratings[1])) return;
  const raise = direction(ratings[0]) === 'raise';
  const supportIds = ratings.slice(0, 2).map((s) => s.id);
  const id = digest(['suggest', scope, rule.kind, raise, supportIds]);
  return {
    id,
    rule: { ...rule, raise },
    supportIds,
    undo: false,
    text:
      'Based on your last two ratings, rank ordinary ' +
      topic(rule.kind) +
      ' updates ' +
      (raise ? 'higher' : 'lower') +
      ' here? Urgent alerts and permissions stay the same.',
  };
}

function rankingOptions(
  a: Account,
  scope: Scope,
  config: InsightSettings,
  events: Signal[],
  rule: Tuning,
): Suggestion[] {
  const { kind } = rule;
  const choices = a.continuity;
  if (choices?.contextual?.some((t) => matches(rule, t)))
    return [
      {
        id: digest(['undo-context', scope, kind]),
        rule,
        contextual: true,
        effect: 'briefing',
        undo: true,
        text: 'Restore normal timing for ' + topic(kind) + ' updates outside releases?',
      },
    ];
  const existing = choices?.tuning?.find((t) => matches(rule, t));
  if (existing)
    return [
      {
        id: digest(['cancel', existing]),
        text:
          'Restore normal ranking for ' +
          topic(kind) +
          ' updates? You previously chose ' +
          (existing.raise ? 'higher' : 'lower') +
          ' priority.',
        rule: existing,
        undo: true,
      },
    ];
  const contextual =
    !!a.settings.briefingTime &&
    (kind === 'failure' || kind === 'dependency') &&
    !choices?.briefingTopics?.some((t) => matches(rule, t)) &&
    canNotify(a, config, kind);
  // Keep a declined question from turning into a competing proposal based
  // solely on the positive half of the same ratings.
  const proposed = clarification(scope, events, rule, contextual) ?? rankingAdvice(scope, events, rule);
  return proposed && !choices?.dismissed?.includes(proposed.id) ? [proposed] : [];
}

function evidence(a: Account, scope: Scope, kind: Category, now: number) {
  const p = a.settings;
  const byId = new Map<string, Signal>();
  for (const s of a.signals ?? []) {
    if (!s.ranked || s.kind !== kind || !sameDestination(s, scope) || !p.sources.includes(s.source)) continue;
    if (s.expires <= now || s.at > now) continue;
    if ((byId.get(s.id)?.at ?? -Infinity) < s.at) byId.set(s.id, s);
  }
  return [...byId.values()]
    .filter(
      (s) =>
        (p.reliability?.learnOutcomes && s.reason.startsWith('outcome_')) ||
        (p.reliability?.learnBehavior && s.reason.startsWith('behavior_')),
    )
    .sort((x, y) => y.at - x.at);
}

export function suggestions(a: Account, scope: Scope, config: InsightSettings, now: number) {
  const p = a.settings;
  if (
    !p.personalize ||
    config.personalizationEnabled === false ||
    !(p.reliability?.learnOutcomes || p.reliability?.learnBehavior)
  )
    return [];
  const list: Suggestion[] = [];
  for (const kind of new Set(p.categories)) {
    if (!visible(config, kind)) continue;
    const events = evidence(a, scope, kind, now);
    // Undo controls and delivery feedback must remain reachable even when
    // GAIA has a question about ranking or the owner has declined it.
    const delivery = deliveryAdvice(a, scope, config, events, { ...scope, kind, raise: false });
    list.push(...delivery);
    if (!p.reliability.learnOutcomes) continue;
    const ranking = rankingOptions(a, scope, config, events, { ...scope, kind, raise: true });
    // Do not offer two different briefing schedules for the same topic at once.
    const offersTiming = delivery.some((o) => !o.undo && o.effect === 'briefing');
    list.push(...ranking.filter((o) => o.undo || !o.contextual || !offersTiming));
  }
  return list;
}

export function decide(
  a: Account,
  scope: Scope,
  config: InsightSettings,
  now: number,
  id: string,
  accept: boolean,
) {
  const option = suggestions(a, scope, config, now).find((s) => s.id === id);
  if (!option) throw new AppError(409, 'That suggestion is no longer available.');
  const next = structuredClone(a.continuity ?? emptyContinuity());
  if (!accept && option.undo) throw new AppError(400, 'This preference has already been accepted.');
  if (!accept) next.dismissed = [...(next.dismissed ?? []), id].slice(-128);
  if (accept && option.effect === 'channels')
    throw new AppError(400, 'Review your delivery settings to choose channels.');
  if (accept && option.contextual) {
    const rules = (next.contextual ?? []).filter(
      (t) => !sameDestination(t, scope) || t.kind !== option.rule.kind,
    );
    if (!option.undo) rules.push({ ...scope, kind: option.rule.kind });
    next.contextual = rules;
  } else if (accept && option.effect === 'briefing') {
    const rules = (next.briefingTopics ?? []).filter(
      (t) => !sameDestination(t, scope) || t.kind !== option.rule.kind,
    );
    if (!option.undo) rules.push({ ...scope, kind: option.rule.kind });
    next.briefingTopics = rules.slice(-128);
  } else if (accept) {
    const rules = (next.tuning ?? []).filter((t) => !matches(t, option.rule));
    if (!option.undo) rules.push(option.rule);
    next.tuning = rules.slice(-128);
  }
  return { next };
}
