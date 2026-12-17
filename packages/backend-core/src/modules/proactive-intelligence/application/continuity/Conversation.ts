import { z } from 'zod';
import type { InsightService } from '../InsightService.js';
import type { Scope } from '../../domain/Insight.js';
import { relationTypes } from '../../domain/continuity/Continuity.js';
import { reserved } from '../../domain/continuity/Tracking.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

export const inquiry = z.strictObject({
  focus: z.enum(['waiting', 'changes', 'quiet', 'priorities', 'blockers', 'learning']),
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

// Chat and voice share this projection. Reading it never acknowledges a visit,
// advances a goal or returns unrelated unlinked records from the link picker.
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
  const situations = current.map((b) => ({
    id: b.id,
    title: b.title,
    updatedAt: b.updatedAt,
    summary: b.summary,
    plan: b.plan,
    outlook: b.outlook,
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
