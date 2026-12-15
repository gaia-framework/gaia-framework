import { decide } from '../reliability/Suggestions.js';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../../../shared/types/errorTypes.js';
import {
  currentGoals,
  emptyContinuity,
  retained,
  type ContinuityUpdate,
  type Goal,
} from '../../domain/continuity/Continuity.js';
import { reserved, tracker } from '../../domain/continuity/Tracking.js';
import { sameDestination, type Scope, type InsightSettings } from '../../domain/Insight.js';
import type { Account } from '../Ports.js';
import type { Command } from './Contract.js';

const invalid = (message: string) => new AppError(400, message);
function editGoal(a: Account, s: Scope, cmd: Extract<Command, { action: 'save_goal' }>, now: number): Goal {
  const goals = a.continuity?.goals ?? [];
  const current = currentGoals(a.continuity, s);
  if (!cmd.id && (current.length >= 12 || goals.length >= 100))
    throw invalid('Remove a goal before adding another.');
  const previous = current.find((g) => g.id === cmd.id);
  const targetAt = cmd.targetAt === undefined ? previous?.targetAt : (cmd.targetAt ?? undefined);
  const labels = new Set<string>();
  const steps = cmd.steps.map((step) => {
    if (labels.has(step.label)) throw invalid('Use distinct steps.');
    labels.add(step.label);
    const parsed = tracker(step.label);
    if (!parsed && reserved(step.label)) throw invalid('Check the tracking step format.');
    const minutes =
      step.minutes === undefined
        ? previous?.steps.find((s) => s.label === step.label)?.minutes
        : step.minutes;
    return { label: step.label, done: !parsed && step.done, ...(minutes && { minutes }) };
  });
  const trackers = current
    .filter((g) => g.state === 'active' && g.id !== cmd.id)
    .flatMap((g) => g.steps)
    .filter((x) => reserved(x.label));
  if (cmd.state === 'active' && trackers.length + steps.filter((x) => reserved(x.label)).length > 12)
    throw invalid('Use up to 12 automated steps per destination.');
  const otherChecks = goals
    .filter((g) => g.id !== cmd.id && g.state === 'active')
    .flatMap((g) => g.steps)
    .filter((x) => reserved(x.label));
  if (cmd.state === 'active' && otherChecks.length + steps.filter((x) => reserved(x.label)).length > 48)
    throw invalid('Pause another goal before adding more than 48 automated steps across your account.');
  return {
    ...s,
    targetAt,
    id: cmd.id ?? randomUUID(),
    title: cmd.title,
    state: cmd.state,
    steps,
    changedAt: now,
  };
}
export function changeChoices(
  a: Account,
  s: Scope,
  cmd: Command,
  config: InsightSettings,
  now: number,
): ContinuityUpdate {
  const next = structuredClone(a.continuity ?? emptyContinuity());
  if (cmd.action === 'situation_link') throw invalid('Check the current link first.');
  if (cmd.action === 'settings') {
    if (
      cmd.spokenBriefings &&
      (!a.settings.voice || config.voiceEnabled === false || config.deliveryEnabled === false)
    )
      throw invalid('Enable voice offers before spoken briefings.');
    if (cmd.workSchedule) next.workSchedule = [...cmd.workSchedule].sort((a, b) => a.day - b.day);
    if (cmd.spokenBriefings !== undefined) next.spokenBriefings = cmd.spokenBriefings;
    if (cmd.briefingLength !== undefined) next.briefingLength = cmd.briefingLength;
    if (cmd.investigationLimit !== undefined) next.investigationLimit = cmd.investigationLimit;
    for (const k of [
      'rememberFeedback',
      'smartCatchUp',
      'backgroundInvestigations',
      'reviewBehavior',
    ] as const) {
      if (cmd[k] !== undefined) next[k] = cmd[k];
    }
    const allowed = retained(next, a.settings);
    if ((cmd.rememberFeedback || cmd.reviewBehavior) && config.personalizationEnabled === false)
      throw invalid('Personalization is disabled on this server.');
    if (
      next.rememberFeedback !== allowed.rememberFeedback ||
      next.reviewBehavior !== allowed.reviewBehavior ||
      next.backgroundInvestigations !== allowed.backgroundInvestigations
    )
      throw invalid('Enable the related permissions in Insights settings first.');
    if (next.rememberFeedback !== !!a.continuity?.rememberFeedback) next.rankingSince = now;
    return { next };
  }
  if (cmd.action === 'reset') {
    if (!cmd.id) next.contextual = next.contextual?.filter((t) => !sameDestination(s, t));
    if (!cmd.id) next.tuning = next.tuning?.filter((t) => !sameDestination(s, t));
    if (!cmd.id) next.briefingTopics = next.briefingTopics?.filter((t) => !sameDestination(s, t));
    return { next, reset: { ...s, id: cmd.id } };
  }
  if (cmd.action !== 'save_goal' && cmd.action !== 'delete_goal')
    return decide(a, s, config, now, cmd.id, cmd.action === 'accept_suggestion');
  const existing = next.goals.find((g) => g.id === cmd.id && sameDestination(g, s));
  if (cmd.id && !existing) throw new AppError(404, 'Goal unavailable');
  if (cmd.action === 'delete_goal') next.goals = next.goals.filter((g) => g !== existing);
  else {
    const goal = editGoal(a, s, cmd, now);
    const event = !existing
      ? 'created'
      : goal.state === existing.state
        ? 'updated'
        : goal.state === 'active'
          ? 'resumed'
          : goal.state;
    goal.changes = [
      ...(existing?.changes ?? []).slice(-19),
      { event, at: now, done: goal.steps.filter((x) => x.done).length },
    ];
    if (existing) Object.assign(existing, goal);
    else next.goals.push(goal);
  }
  return { next };
}
