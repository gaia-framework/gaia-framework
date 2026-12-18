import { UnappliedSituation } from './UnappliedSituation.js';
import { planningFields } from './PlanningContract.js';
import { z } from 'zod';
import type { InsightService } from '../InsightService.js';
import type { Scope } from '../../domain/Insight.js';
import { relationTypes } from '../../domain/continuity/Continuity.js';
import { reserved, tracker } from '../../domain/continuity/Tracking.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

export const inquiry = z.strictObject({
  ...planningFields,
  availableMinutes: planningFields.availableMinutes.describe(
    'Only for a specific duration the user has free now. Omit for goal reviews, deadlines and comparisons.',
  ),
  availableUntil: planningFields.availableUntil.describe(
    'Only for a user-specified end of their current free time. Omit for goal reviews, deadlines and comparisons.',
  ),
  goalTitle: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('Only the goal name, without surrounding words such as current, my, or goal, unless part of the title.'),
  focus: z
    .enum(['waiting', 'priorities', 'changes', 'quiet', 'blockers', 'learning', 'scenario'])
    .describe('Use waiting for a goal review, priorities for a time budget, and scenario only for a what-if change.'),
  goalId: z.uuid().optional(),
});
const pinnedUpdate = z.strictObject({
  relation: z
    .enum(relationTypes)
    .optional()
    .describe(
      'Only include a relationship the owner explicitly requested. dependsOn means the goal depends on the update. Labels never prove completion or grant permissions.',
    ),
  itemId: z.uuid(),
  itemRevision: z.number().int().positive(),
  revision: z
    .number()
    .int()
    .nonnegative()
    .describe('Exact top-level revision from review_situations. Never infer it from an empty list.'),
});
const manualText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (text) => !/\p{Cc}/u.test(text) && !reserved(text.toLowerCase()),
      'Use plain text without a tracking prefix.',
    );
export const follow = pinnedUpdate.extend({ goalId: z.uuid() });
export const startSituation = pinnedUpdate.extend({ title: manualText(100), step: manualText(180) });
export type SituationRequest = z.infer<typeof follow> | z.infer<typeof startSituation>;
const destination = (s: Scope) => ({
  projectId: s.projectId ?? undefined,
  assistantId: s.assistantId ?? undefined,
});

// Providers sometimes include the caller's possessive or determiner in a
// read-only question. Match the entire title and never strip a real title.
function requestedTitle(input: string | undefined, titles: string[]) {
  const exact = input?.trim().toLowerCase();
  if (!exact || titles.includes(exact)) return exact;
  const subject = exact.replace(/^(?:my|the) /, '');
  const candidates = [exact, subject, subject.replace(/^current /, '')];
  const variants = candidates.flatMap(title => [title, title.replace(/ goal$/, '')]);
  const found = new Set(variants.filter(title => titles.includes(title)));
  return found.size === 1 ? [...found][0] : undefined;
}

async function resolveGoal(
  service: InsightService,
  userId: string,
  scope: Scope,
  goalTitle: string | undefined,
  scenario: z.infer<typeof inquiry>['scenario'],
) {
  const current = await service.continuity.read(userId, destination(scope));
  const goals = current.goals.filter((goal) => goal.state === 'active' && goal.steps.some((step) => !step.done));
  const title = requestedTitle(goalTitle, current.goals.map((goal) => goal.title.trim().toLowerCase()));
  const matches = goals.filter((goal) => goal.title.trim().toLowerCase() === title);
  const { revision } = current;
  if (matches.length !== 1) {
    return {
      revision,
      goals: goals.map((goal) => ({ goalId: goal.id, title: goal.title })),
      ...(scenario && { requestedChange: scenario }),
      guidance:
        'These are all available goals, not matches. If the user identified one clearly, retry now with its ' +
        'goalId and this revision. For comparisons pass requestedChange unchanged as scenario. ' +
        'If still ambiguous clarify by title. Never ask for internal IDs.',
    };
  }

  const [goal] = matches;
  if (scenario) return service.continuity.planning(userId, scope, { goalId: goal.id, revision, scenario });

  // A clarification about one milestone only needs current facts. Never turn
  // a missing hypothetical change into an invented comparison.
  return {
    revision,
    goalId: goal.id,
    title: goal.title,
    steps: goal.steps,
    outlook: current.situations.find((item) => item.id === goal.id)?.outlook,
    guidance:
      'Claim only what each step verifies. Publication does not prove CI passed. ' +
      'To compare a change, supply a scenario, this goalId and revision.',
  };
}

// Chat and voice share this projection. Reading it never acknowledges a visit,
// advances a goal or returns unrelated unlinked records from the link picker.
export async function reviewSituations(service: InsightService, userId: string, s: Scope, input: unknown) {
  const { focus, goalId, goalTitle, revision, scenario, availableMinutes, availableUntil } = inquiry.parse(input);
  try {
    if (availableMinutes !== undefined || availableUntil !== undefined) {
      if (goalTitle || !['waiting', 'priorities', 'scenario'].includes(focus))
        return { needs: 'For a time budget use priorities and an optional verified goal ID. Review other questions separately.' };

      // Budgets always use the current schedule. If a caller also sent a
      // hypothetical, explicitly separate the baseline from any comparison.
      const current = await service.continuity.planning(userId, s, {
        revision, goalId, availableMinutes, availableUntil,
      });
      if (!scenario) return current;
      return {
        currentScheduleOnly: current,
        comparisonCalculated: false,
        guidance: 'This answers only what fits now. For a what-if, call again without a time budget.',
      };
    }

    if (scenario && goalId && revision !== undefined)
      return await service.continuity.planning(userId, s, { revision, goalId, scenario });
    if ((scenario || goalTitle) && !goalId && revision === undefined)
      return await resolveGoal(service, userId, s, goalTitle, scenario);
    if (scenario || focus === 'scenario' || goalTitle)
      return { needs: 'For a comparison provide one change and a goal title, or a goal ID and its current revision.' };
    return await briefing(service, userId, s, { focus, goalId });
  } catch (error) {
    if (!(error instanceof UnappliedSituation)) throw error;
    if (error.statusCode === 400) return { needs: error.message };
    return { unavailable: true, guidance: 'No verified estimate. Check planning access and refresh the selected goal before trying again.' };
  }
}

export async function briefing(service: InsightService, userId: string, s: Scope, input: unknown) {
  const { focus, goalId } = inquiry.parse(input);
  const scope = destination(s);
  const c = await service.continuity.read(userId, scope);
  const current = c.situations.filter((b) =>
    goalId ? b.id === goalId : c.goals.some((g) => g.id === b.id && g.state === 'active'),
  );
  if (goalId && !current.length) throw new AppError(404, 'Situation unavailable');
  const trusted = (link: { relationship: string }) =>
    link.relationship === 'confirmed' || link.relationship === 'verified';
  function evidence(id: string) {
    if (focus !== 'waiting' && focus !== 'blockers') return;
    const steps = c.goals.find((goal) => goal.id === id)?.steps;
    if (focus === 'blockers' || goalId) return steps;
    // The first spoken clarification can arrive before a second lookup.
    // Only attach bounded, current tracking results to an explicit goal review.
    const checks = steps?.filter((step) => step.detail && tracker(step.label)).slice(0, 4);
    return checks?.length ? checks : undefined;
  }

  const situations = current.map((b) => ({
    id: b.id,
    title: b.title,
    updatedAt: b.updatedAt,
    summary: b.summary,
    plan: b.plan,
    outlook: b.outlook,
    steps: evidence(b.id),
    findings: focus === 'blockers' ? b.investigation : undefined,
    links: b.links.filter(trusted).slice(0, 8),
    history: focus === 'changes' ? b.history.slice(0, 6) : undefined,
  }));
  const common = { revision: c.revision, situations };
  if (focus === 'learning')
    return {
      revision: c.revision,
      suggestions: c.suggestions,
      reflections: c.reflections,
      evaluation: c.evaluation,
    };
  if (focus === 'quiet')
    return { ...common, destinationWideReasons: (await service.review.quiet(userId, scope)).reasons };
  if (focus === 'changes') {
    const visit = await service.review.catchUp(userId, scope);
    const changed = situations
      .map((b) => ({
        ...b,
        history: b.history?.filter((e) => !visit.lastVisitAt || e.at > visit.lastVisitAt!),
      }))
      .filter((b) => b.history?.length);
    const ids = new Set(current.flatMap((b) => b.links.filter(trusted).map((l) => l.itemId)));
    return {
      revision: c.revision,
      situations: changed,
      lastVisitAt: visit.lastVisitAt,
      updates: visit.items
        .filter((i) => !goalId || ids.has(i.id))
        .slice(0, 8)
        .map((i) => ({ id: i.id, title: i.title, why: i.why })),
    };
  }
  if (focus === 'priorities' && !goalId) {
    const items = await service.list(userId, { ...scope, limit: 8 }, false);
    return {
      ...common,
      priorities: items.items.map((i) => ({ id: i.id, title: i.title, why: i.why, plan: i.planningNote })),
    };
  }
  return common;
}
export async function track(
  service: InsightService,
  userId: string,
  s: Scope,
  input: unknown,
  recheck?: () => Promise<void>,
) {
  return service.continuity.linkSituation(userId, s, follow.parse(input), recheck);
}

export async function start(
  service: InsightService,
  userId: string,
  s: Scope,
  input: unknown,
  recheck?: () => Promise<void>,
) {
  return service.continuity.linkSituation(userId, s, startSituation.parse(input), recheck);
}
