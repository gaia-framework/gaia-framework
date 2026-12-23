import { RunDiagnosticsSchema } from '../../../../../models/runs/RunDiagnosticsSchema.js';
import { z } from 'zod';
import { DateTimeSchema } from '../../../openapi/coreSchemas.js';
import { FeedbackSchema, RunInspectionIdSchema } from '../../../requests/runs/RunInspectionRequestSchema.js';

const count = z.number().int().nonnegative();
const status = z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']);
const usage = z.object({
  inputTokens: count.optional(),
  outputTokens: count.optional(),
  cachedInputTokens: count.optional().describe('Included in input tokens.'),
  reasoningOutputTokens: count.optional().describe('Included in output tokens.'),
  reportedCostMicroUnits: count.optional(),
  estimatedCostMicroUnits: count.optional().describe('Only for requests without a reported cost.'),
});

const event = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('state'), state: z.string(), at: DateTimeSchema }),
  z.object({
    kind: z.literal('reservation'),
    usage,
    at: DateTimeSchema,
    reservedCostMicroUnits: count.optional().describe('Original budget hold, excluded from cost totals.'),
  }),
  z.object({ kind: z.literal('tool'), name: z.string(), status: z.string(), at: DateTimeSchema }),
  z.object({ kind: z.literal('approval'), status: z.string(), at: DateTimeSchema, decidedAt: DateTimeSchema.optional() }),
  z.object({
    kind: z.literal('subagent'), runId: RunInspectionIdSchema, status, at: DateTimeSchema,
    completedAt: DateTimeSchema.optional(),
  }),
]);

const totals = usage.extend({
  reservations: count, missingTokenReports: count, unpriced: count,
});

const versions = z.object({
  instructions: z.string().optional(),
  tools: z.string().optional(),
  settings: z.string().optional(),
  agent: z.string().optional(),
  release: z.string().optional(),
}).describe('Admission markers, scoped to the owner. Absent for earlier snapshots.');

const teamTurn = z.object({
  status: z.string(),
  tasks: count,
  accepted: count,
  attempts: count,
});

const team = teamTurn.extend({
  partial: z.boolean(),
  startedAt: DateTimeSchema.optional(),
  finishedAt: DateTimeSchema.optional(),
  peakConcurrentAttempts: count.optional().describe('Peak overlapping admission windows, including waits.'),
  allowances: z.array(z.object({
    resource: z.string(),
    limit: count,
    used: count,
    remaining: count,
  })).describe('Configured root ledger limits. Usage includes outstanding holds.'),
  assignments: z.array(z.object({
    key: z.string(),
    role: z.string(),
    state: z.string(),
    dependsOn: z.array(z.string()),
    dependencyWaitMs: count.optional(),
    reviews: z.array(z.object({
      decision: z.string(),
      actor: z.string(),
      attempt: count.optional(),
      decidedAt: DateTimeSchema,
    })).optional().describe('Ordered review decisions, including blocks and decisions before assignment. No free text.'),
    attempts: z.array(z.object({
      attempt: count,
      childRunId: RunInspectionIdSchema,
      worker: count.optional().describe('Team-local worker number shared by attempts using the same worker.'),
      role: z.string().optional().describe('Role key at admission, before subsequent plan edits.'),
      status: z.string(),
      admittedAt: DateTimeSchema.optional(),
      completedAt: DateTimeSchema.optional(),
      decision: z.string().optional(),
      decidedAt: DateTimeSchema.optional(),
      reviewWaitMs: count.optional(),
      approvalWaitMs: count.optional(),
      pendingApproval: z.boolean().optional(),
      revisionRequested: z.boolean(),
    })),
  })),
  messages: z.array(z.object({
    senderRunId: RunInspectionIdSchema,
    recipientRunId: RunInspectionIdSchema,
    queuedAt: DateTimeSchema,
    retrievedAt: DateTimeSchema.optional(),
    status: z.enum(['pending', 'retrieved', 'unretrieved', 'unknown']),
  })).describe('Inbox retrieval by the addressed attempt does not prove use of a message.'),
});

export const ConversationInspectionSchema = z.object({
  conversationId: z.string(),
  turns: z.array(z.object({
    runId: RunInspectionIdSchema,
    status,
    createdAt: DateTimeSchema,
    completedAt: DateTimeSchema.optional(),
    model: z.string().optional(),
    historyMessages: count.optional(),
    inputContextTokens: count.optional().describe('First retained prepared context measurement, when available. Excludes descendants.'),
    toolCalls: count,
    childRuns: count,
    team: teamTurn.optional(),
    usage: totals,
    versions: versions.optional(),
  })).max(100),
  usage: totals,
  childUsage: totals.describe('Subset of usage attributable to descendants.'),
  models: z.array(z.object({ model: z.string().optional(), usage: totals })),
  toolCalls: count.describe('Recorded tool requests, including rejected requests.'),
  childRuns: count,
  modelSwitches: count.describe('Changes between adjacent known turn models within this page.'),
  partial: z.boolean(),
  nextBefore: RunInspectionIdSchema.optional(),
}).meta({ id: 'CoreConversationInspection' });

export const RunInspectionSchema = z.object({
  team: team.optional(),
  versions: versions.optional(),
  diagnostics: RunDiagnosticsSchema.optional(),
  tree: z.object({
    nodes: z.array(z.object({
      runId: RunInspectionIdSchema, parentRunId: RunInspectionIdSchema.optional(), status: z.string(),
      createdAt: DateTimeSchema, completedAt: DateTimeSchema.optional(), model: z.string().optional(), usage: totals,
    })),
    usage: totals, partial: z.boolean(),
  }).optional(),
  feedback: FeedbackSchema.optional(),
  feedbackEnabled: z.boolean().optional(),
  runId: RunInspectionIdSchema,
  status,
  statusDetail: z.string().optional(),
  origin: z.string().optional(),
  createdAt: DateTimeSchema,
  completedAt: DateTimeSchema.optional(),
  model: z.string().optional().describe('Selected model at admission. Auxiliary requests may use different models.'),
  admissionTraceId: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  context: z.object({
    historyMessages: count.optional(),
    availableTools: count.optional(),
    scope: z.enum(['default', 'project-only']).optional(),
    memoryClaims: count.optional(),
    compactions: count.optional(),
    contextCountingSkips: count.optional(),
  }),
  usage: usage.extend({
    reservations: count,
    missingTokenReports: count.describe('Reservations missing input or output totals.'),
    unpriced: count.describe('Reservations without reported or estimated cost.'),
  }),
  timeline: z.array(event),
  gaps: z.array(z.enum(['snapshot_unavailable', 'events_unavailable', 'records_limited'])),
}).meta({ id: 'CoreRunInspection' });

const createdAt = '2026-10-23T12:00:00.000Z';
const completedAt = '2026-10-23T12:00:01.140Z';
const estimate = { inputTokens: 220, outputTokens: 24, estimatedCostMicroUnits: 314 };

export const inspectionExample = {
  runId: '8b91451c-90a7-4a2b-8c89-9bffabb83250',
  status: 'completed',
  origin: 'interactive',
  createdAt,
  completedAt,
  model: 'example/assistant',
  context: { historyMessages: 2, availableTools: 4, scope: 'default' },
  usage: { reservations: 1, unpriced: 0, missingTokenReports: 0, ...estimate },
  timeline: [
    { kind: 'state', at: createdAt, state: 'created' },
    { kind: 'reservation', at: '2026-10-23T12:00:00.041Z', usage: estimate, reservedCostMicroUnits: 1400 },
    { kind: 'state', at: completedAt, state: 'completed' },
  ],
  gaps: [],
};
