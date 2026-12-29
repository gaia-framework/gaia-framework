import { z } from 'zod';

const count = z.number().int().nonnegative().safe();
const status = z.enum(['completed', 'failed', 'cancelled', 'queued', 'running', 'unknown']);
const tools = z.array(z.object({
  tool: z.string().regex(/^(?:custom_[1-9][0-9]?|custom_100|generate_image|edit_image|layerize_image|team_plan|team_edit|team_read|team_assign|team_decide|team_send|team_inbox|team_ack|team_artifact_publish|team_artifact_update|team_artifact_list|team_artifact_read|team_artifact_compare|generate_video|generate_music|get_video_models|subagent_wait|subagent_inspect|subagent_spawn|subagent_send|subagent_message|subagent_list)$/),
  status: z.enum(['started', 'requires_approval', 'approved', 'denied', 'executing', 'rejected', 'cancelled', 'completed', 'failed', 'unknown']),
}).strict()).max(100);
const approvals = z.array(z.enum(['approved', 'rejected', 'expired', 'pending', 'unknown'])).max(100);
const children = z.array(status).max(100);
const measures = ['durationMs', 'inputTokens', 'outputTokens', 'reportedCostMicroUnits', 'compactions'] as const;
const thresholds = z.object({
  durationMs: count.optional(),
  inputTokens: count.optional(),
  outputTokens: count.optional(),
  reportedCostMicroUnits: count.optional(),
  compactions: count.optional(),
}).strict();

const treeUsage = thresholds.pick({ inputTokens: true, outputTokens: true, reportedCostMicroUnits: true });
const boardCounts = z.object({
  status: z.enum(['active', 'sealed', 'partial', 'complete', 'failed', 'cancelled']),
  tasks: count, accepted: count, abandoned: count, attempts: count, retries: count, dependencies: count,
  messages: count, delivered: count,
  acknowledged: count.optional(),
  artifactVersions: count.optional(),
  evidenceTasks: count.optional(),
  evidenceAccepted: count.optional(),
  reviewsAccepted: count.optional(),
  revisionRequests: count.optional(),
}).strict();

export const sampleSchema = thresholds.extend({
  team: boardCounts.extend({ tree: treeUsage.extend({ partial: z.boolean() }) }).optional(),
  version: z.literal(1), status, partial: z.boolean(), tools, approvals, children,
}).strict();

const expectation = z.object({
  status, tools, approvals, children,
  team: boardCounts.partial().extend({ maximum: treeUsage.optional() }).optional(),
  maximum: thresholds.optional(),
}).strict();

const feedbackReason = z.enum(['incorrect', 'wrong_tool', 'incomplete', 'slow', 'instructions', 'other']).optional();
const identifier = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const suiteSchema = z.object({
  version: z.literal(1),
  cases: z.array(z.object({
    id: identifier,
    feedback: z.enum(['positive', 'negative', 'unrated']).default('unrated'),
    feedbackReason,
    turns: z.array(expectation).min(1).max(100),
  }).strict().refine(item => !item.feedbackReason || item.feedback === 'negative')).min(1).max(1000),
}).strict().refine(suite => new Set(suite.cases.map(item => item.id)).size === suite.cases.length);

const rating = z.object({
  rating: z.enum(['positive', 'negative']),
  reason: feedbackReason,
}).strict();

/** Never infer a passing expectation from a recorded action or retain the inspector payload. */
export function reviewedCase(id: string, expected: unknown, feedback: unknown, evidence: unknown) {
  const label = rating.parse(feedback);
  const sample = sampleSchema.parse(evidence);
  if (!['completed', 'failed', 'cancelled'].includes(sample.status)) throw new Error('Run is unfinished');

  const suite = suiteSchema.parse({
    version: 1, cases: [{ id, feedback: label.rating, feedbackReason: label.reason, turns: [expected] }],
  });

  return { suite, sample };
}

export type AgentSample = z.infer<typeof sampleSchema>;
type Expectation = z.infer<typeof expectation>;

/** Compare retained observations. A decision and an invocation are distinct facts, never causal proof. */
export function compareTurn(expected: Expectation, sample: AgentSample): string[] {
  const failures: string[] = [];
  if (sample.team?.tree.partial) failures.push('partial_team');
  if (expected.team) failures.push(...compareTeam(expected.team, sample.team));
  if (sample.partial) failures.push('partial_history');
  if (sample.status !== expected.status) failures.push('status');
  for (const key of ['tools', 'approvals', 'children'] as const) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(sample[key])) failures.push(key);
  }

  for (const key of measures) {
    const ceiling = expected.maximum?.[key];
    if (ceiling === undefined) continue;
    const value = sample[key];
    if (value === undefined) failures.push(key + '_missing');
    else if (value > ceiling) failures.push(key + '_over_limit');
  }

  return failures;
}

function compareTeam(expected: NonNullable<Expectation['team']>, actual: AgentSample['team']) {
  if (!actual) return ['team_missing'];

  const errors = [];
  for (const field of boardCounts.keyof().options) {
    if (expected[field] !== undefined && expected[field] !== actual[field]) errors.push('team_' + field);
  }
  for (const field of treeUsage.keyof().options) {
    const ceiling = expected.maximum?.[field];
    if (ceiling === undefined) continue;
    const value = actual.tree[field];
    if (value === undefined) errors.push('team_' + field + '_missing');
    else if (value > ceiling) errors.push('team_' + field + '_over_limit');
  }
  return errors;
}

export async function evaluateSuite(dataset: unknown, load: (id: string, turn: number) => Promise<unknown>) {
  const suite = suiteSchema.parse(dataset);
  const results = [];
  let failed = 0;
  let turns = 0;

  for (const item of suite.cases) {
    const failures = [];
    for (const [index, expected] of item.turns.entries()) {
      const sample = sampleSchema.parse(await load(item.id, index + 1));
      const reasons = compareTurn(expected, sample);
      turns++;

      if (reasons.length) failures.push({ turn: index + 1, reasons });
    }

    if (failures.length) failed++;
    results.push({
      id: item.id, feedback: item.feedback, ...(item.feedbackReason && { feedbackReason: item.feedbackReason }), failures,
    });
  }

  return { version: 1, cases: results.length, turns, failed, results };
}
