import { z } from 'zod';
import type { HttpApiContract } from '../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../shared/http/openapi/contractHelpers.js';
import { selectContext, resolveContext, clearContext } from '../../application/ContextService.js';
import * as continuity from '../../application/continuity/Contract.js';
import * as input from '../../application/Input.js';
const tags = ['Activity'];
const text = z.string(),
  count = z.int().nonnegative(),
  flag = z.boolean(),
  time = z.iso.datetime();
const errors = errorResponses(400, 401, 403, 404, 409, 429, 500, 503);
const row = z.object({
  id: text,
  source: text,
  sourceId: text,
  title: text,
  detail: text,
  status: text,
  updatedAt: time,
  revision: count,
  actions: z.array(text),
  needsYou: flag,
  conversationId: text.optional(),
  projectId: text.optional(),
  assistantId: text.optional(),
  nextCheckAt: time.optional(),
  done: count.optional(),
  total: count.optional(),
  changeLimit: count.optional(),
  changesUsed: count.optional(),
});
const summary = z.object({ needsYou: count, active: count, asOf: time, partial: z.array(text) });
const step = z.object({
  label: text,
  kind: text,
  status: text,
  detail: text,
  patch: text.optional(),
  dependsOn: z.array(count).optional(),
  version: count.optional(),
  verifiedAt: time.optional(),
  executionId: text.optional(),
  authorizedAt: time.optional(),
});
const assignment = row.extend({
  replaces: input.proposal.shape.replaces,
  goalId: text.optional(),
  objective: text,
  permission: text,
  expiresAt: time,
  steps: z.array(step),
  events: z.array(z.object({ at: time, message: text })),
  result: text.optional(),
});
const capabilities = z.object({
  planning: z.object({ enabled: z.boolean(), maxReplans: count, shadow: z.boolean() }).optional(),
  frozen: flag,
  policyRevision: count,
  metrics: z
    .object({
      pendingNotifications: count,
      oldestPendingSeconds: count,
      retries: count,
      duplicateChangesBlocked: count,
      completed: count,
      failed: count,
      uncertain: count,
    })
    .optional(),
  dailyChangeLimit: count.optional(),
  dailyChangesUsed: count.optional(),
  ownerDailyLimit: count.nullable().optional(),
  contextAllowed: flag.optional(),
  contextAvailable: flag.optional(),
  workflows: flag,
  reminders: flag,
  selectedReminders: flag.optional(),
  drafts: flag,
  releases: flag.optional(),
  releaseActions: z.array(text).optional(),
  resolverAvailable: flag.optional(),
  enabled: flag,
  mode: z.enum(['off', 'observe', 'prepare', 'execute']),
  context: flag,
  maxSteps: count,
});
const parameters = [pathParameter('id', z.uuid())];
const id = '353ab1cb-cb13-42e9-b514-dfea94cb60b5';
const decision = { requestId: 'e2fa8583-9bed-4edb-9661-a71a1f3d25c3', revision: 1 };
const at = '2026-12-15T10:00:00.000Z';
const code = '56AD88BC239A';
const draft = { objective: 'Check package publication', permission: 'prepare', steps: ['npm example@1.2.3'] };
const counts = { needsYou: 0, active: 1, asOf: at, partial: [] };
const example = {
  id,
  source: 'delegation',
  sourceId: id,
  title: draft.objective,
  status: 'monitoring',
  revision: 2,
  updatedAt: at,
  actions: ['check', 'pause', 'stop'],
  needsYou: false,
  detail: 'Waiting for source verification.',
};
const detail = {
  ...example,
  objective: draft.objective,
  permission: draft.permission,
  expiresAt: '2026-12-22T10:00:00.000Z',
  steps: [{ label: draft.steps[0], kind: 'npm', status: 'pending', detail: example.detail }],
  events: [{ at, message: example.detail }],
};
const selection = {
  deviceSessionId: '06c520f0-01a0-491d-87af-6d2508802c83',
  selectionId: 'a0789655-d2e0-4aef-91b6-21529bf2b903',
};
const preview = {
  revision: 0,
  asOf: at,
  partial: [],
  total: 0,
  items: [],
  alerts: 'inbox',
  learning: false,
  goals: [],
  routines: [],
  lessons: [],
  suggestions: [],
};
const responses: Record<string, unknown> = {
  getDelegationAdvice: { revision: 1 },
  selectActivityContext: {
    selectionId: selection.selectionId,
    expiresAt: '2026-12-15T10:01:00.000Z',
    title: draft.objective,
  },
  resolveActivityContext: { steps: draft.steps, objective: draft.objective },
  clearActivityContext: { cleared: true },
  listDelegationAppointments: { items: [], incomplete: false },
  listActivity: { ...counts, items: [example] },
  getActivitySummary: counts,
  getActivityContinuity: preview,
  updateActivityContinuity: { ...preview, revision: 1, since: at },
  setDelegationPolicy: {
    enabled: true,
    mode: 'execute',
    context: true,
    maxSteps: 16,
    frozen: true,
    policyRevision: 1,
    workflows: true,
    reminders: true,
    drafts: false,
  },
  getDelegationCapabilities: {
    frozen: false,
    policyRevision: 0,
    workflows: false,
    reminders: false,
    drafts: false,
    enabled: true,
    mode: 'prepare',
    context: true,
    maxSteps: 16,
  },
  proposeDelegation: {
    ...detail,
    revision: 1,
    actions: ['start', 'stop'],
    needsYou: true,
    status: 'proposed',
    detail: 'Review your plan.',
  },
  commandDelegation: {
    ...detail,
    revision: 3,
    status: 'paused',
    detail: 'Paused by you.',
    actions: ['resume', 'stop'],
  },
  shareDelegation: { code, expiresAt: '2026-12-15T10:01:00.000Z' },
  revokeDelegation: { revoked: true },
};
const requests: Record<string, unknown> = {
  getDelegationAdvice: { revision: 1, steps: ['Review release notes'] },
  selectActivityContext: {
    deviceSessionId: selection.deviceSessionId,
    sequence: 1,
    observedAt: at,
    purpose: 'plan',
    assignmentId: id,
    revision: 2,
  },
  resolveActivityContext: selection,
  clearActivityContext: selection,
  updateActivityContinuity: { action: 'seen', asOf: at, revision: 0 },
  setDelegationPolicy: { frozen: true, revision: 0 },
  proposeDelegation: draft,
  startDelegation: { proposalId: id, ...decision },
  commandDelegation: { ...decision, revision: 2, command: 'pause' },
  shareDelegation: { assignmentId: id },
  claimDelegation: { code },
  revokeDelegation: { code },
};
const read = (operationId: string, summary: string, schema: z.ZodType) => ({
  operationId,
  tags,
  summary,
  security: readSecurity.filter((s) => !('apiKeyAuth' in s)),
  responses: { 200: jsonResponse(schema, summary, responses[operationId] ?? detail), ...errors },
});
const post = (operation: string, title: string, body: z.ZodType, schema: z.ZodType = assignment) => ({
  ...read(operation, title, schema),
  security: writeSecurity.filter((s) => !('apiKeyAuth' in s)),
  requestBody: jsonBody(body, requests[operation]),
});
export const delegationHttpContract = {
  router: 'DelegationRouter',
  tags: [
    {
      name: 'Activity',
      description: 'Owner-only background activity, reviewed assignments and temporary handoffs.',
    },
  ],
  paths: {
    '/activity': {
      get: {
        ...read(
          'listActivity',
          'List recent activity for this account',
          summary.extend({ items: z.array(row), nextCursor: text.optional() }),
        ),
        parameters: Object.entries(input.page.shape).map(([k, v]) => queryParameter(k, v)),
      },
    },
    '/delegations/advice': {
      post: post('getDelegationAdvice', 'Review evidence from comparable assignments',
        continuity.adviceRequest, continuity.adviceResponse),
    },
    '/activity/continuity': {
      get: {
        ...read(
          'getActivityContinuity',
          'Read the destination briefing, planning limits, objectives, versioned routines and eligible outcome counts',
          continuity.state,
        ),
        parameters: Object.entries(continuity.scope.shape).map(([k, v]) => queryParameter(k, v)),
      },
      post: post(
        'updateActivityContinuity',
        'Use the current revision to change destination preferences, edit or restore a routine, or preview a plan for separate approval',
        continuity.change,
        continuity.state,
      ),
    },
    '/activity/summary': {
      get: read('getActivitySummary', 'Count active work and review requests', summary),
    },
    '/delegations/appointments': {
      get: read(
        'listDelegationAppointments',
        'Choose a personal appointment from selected calendars in the next seven days',
        z.object({
          items: z.array(z.object({ label: text, title: text, startsAt: time })),
          incomplete: z.boolean(),
        }),
      ),
    },
    '/delegations/capabilities': {
      get: read('getDelegationCapabilities', 'Check deployment limits', capabilities),
    },
    '/delegations/policy': {
      post: post(
        'setDelegationPolicy',
        'Freeze or resume approvals for this account',
        input.policy,
        capabilities,
      ),
    },
    '/delegations/proposals': {
      post: post('proposeDelegation', 'Preview an assignment without starting it', input.proposal),
    },
    '/delegations': { post: post('startDelegation', 'Accept a reviewed proposal', input.accept) },
    '/delegations/{id}': {
      get: { ...read('getDelegation', 'Read a plan and its evidence', assignment), parameters },
    },
    '/delegations/{id}/commands': {
      post: { ...post('commandDelegation', 'Act on the reviewed revision', input.command), parameters },
    },
    '/context/selections': {
      post: post(
        'selectActivityContext',
        'Select one source for a plan',
        selectContext,
        z.object({ selectionId: z.uuid(), title: text, expiresAt: time }),
      ),
    },
    '/context/selections/resolve': {
      post: post(
        'resolveActivityContext',
        'Use a selected source once',
        resolveContext,
        z.object({ steps: z.array(text), objective: text.optional() }),
      ),
    },
    '/context/selections/clear': {
      post: post('clearActivityContext', 'Discard a selection', clearContext, z.object({ cleared: flag })),
    },
    '/context/handoffs': {
      post: post(
        'shareDelegation',
        'Generate a one-minute, single-use handoff',
        input.handoff,
        z.object({ code: text, expiresAt: time }),
      ),
    },
    '/context/handoffs/claim': {
      post: post('claimDelegation', 'Claim on another signed-in device', input.claim),
    },
    '/context/handoffs/revoke': {
      post: post('revokeDelegation', 'Revoke a handoff', input.claim, z.object({ revoked: flag })),
    },
  },
} satisfies HttpApiContract;
