import { briefingRequest, followRequest, mailBriefing, mailFollowUp } from '../../application/mail/FollowContract.js';
import * as planning from '../../application/continuity/PlanningContract.js';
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
import * as input from '../../application/Inputs.js';
import { command, continuityResponse } from '../../application/continuity/Contract.js';
import { reaction, alertFields } from '../../application/reliability/Contract.js';
import { categories, defaults } from '../../domain/Insight.js';
import { defaultPolicy } from '../../domain/reliability/Policy.js';
const text = z.string(),
  flag = z.boolean(),
  count = z.number().int(),
  time = z.iso.datetime();
const evidence = z.object({
  label: text,
  excerpt: text,
  observedAt: time,
  source: text,
  conversationId: text.optional(),
  messageId: text.optional(),
  url: text.optional(),
});
const item = z
  .object({
    id: z.uuid(),
    ...alertFields,
    revision: count,
    kind: z.enum(categories),
    title: text,
    summary: text,
    why: text,
    classification: z.enum(['verified', 'supported', 'suggestion']),
    state: z.enum(['active', 'snoozed', 'resolved', 'dismissed', 'expired', 'withdrawn']),
    urgent: flag,
    historical: flag.optional(),
    read: flag,
    createdAt: time,
    verifiedAt: time,
    expiresAt: time,
    confirmedDueAt: time.optional(),
    investigation: text.optional(),
    snoozedUntil: time.nullable(),
    projectId: text.nullable(),
    assistantId: text.nullable(),
    evidence: z.array(evidence),
    actions: z.array(text),
    revisions: z.array(z.object({ revision: count, at: time, reason: text })).optional(),
    activity: z
      .array(
        z.object({
          action: text,
          status: text,
          at: time,
          conversationId: text.optional(),
          runId: text.optional(),
        }),
      )
      .optional(),
  })
  .meta({ id: 'ProactiveInsight' });
const decision = z.object({
  eligible: count,
  reasons: z.array(z.object({ label: text, code: text, count })),
});
const feed = z.object({ items: z.array(item), nextCursor: text.nullable() });
const sampleTime = '2026-12-13T16:00:00.000Z';
const sampleId = 'd130b865-7083-4567-9a9c-6959c3105b76';
const sampleEvidence = {
  label: 'Saved memory',
  excerpt: 'I will rehearse tomorrow.',
  source: 'memory',
  observedAt: sampleTime,
};
const sampleItem = {
  id: sampleId,
  kind: 'commitment',
  revision: 1,
  title: 'Rehearsal tomorrow',
  summary: sampleEvidence.excerpt,
  why: 'Your chosen date is near.',
  classification: 'supported',
  state: 'active',
  urgent: false,
  read: false,
  createdAt: sampleTime,
  verifiedAt: sampleTime,
  expiresAt: '2026-12-15T16:00:00.000Z',
  snoozedUntil: null,
  projectId: null,
  assistantId: null,
  evidence: [sampleEvidence],
  actions: ['draft'],
};
const sampleContinuity = {
  timeZone: 'America/New_York',
  workSchedule: [
    { day: 1, start: '08:30', end: '16:30' },
    { day: 6, start: '22:00', end: '06:00' },
  ],
  spokenBriefings: false,
  briefingLength: 'brief',
  suggestions: [],
  revision: 1,
  rememberFeedback: false,
  smartCatchUp: false,
  backgroundInvestigations: false,
  reviewBehavior: false,
  groups: [],
  goals: [],
  signals: [],
  reflections: [],
};
const examples: Record<string, unknown> = {
  recommendNextAction: { revision: 1, asOf: sampleTime, limitations: [], availableMinutes: 20, status: 'no_fit' },
  comparePlanningScenario: { revision: 1, asOf: sampleTime, limitations: [], assumption: 'Allow 30 minutes for step 1.', affected: [] },
  getInsightContinuity: sampleContinuity,
  updateInsightContinuity: { ...sampleContinuity, revision: 2, smartCatchUp: true },
  getInsightCatchUp: {
    items: [sampleItem],
    remaining: 0,
    lastVisitAt: null,
    asOf: sampleTime,
    checkpoint: 'a'.repeat(64),
  },
  acknowledgeInsightCatchUp: { reviewed: 1 },
  explainQuietInsights: {
    asOf: sampleTime,
    eligible: 0,
    reasons: [{ code: 'channel', label: 'No available alert channel is enabled.', count: 0 }],
    preview: { eligible: 1, reasons: [] },
  },
  getInsightDiagnostics: {
    lastSweepAt: sampleTime,
    pending: 0,
    staleLease: false,
    modelRequests: 0,
    interruptions: 0,
    sources: [],
  },
  previewInsightHistory: { previewId: sampleId, expiresAt: sampleTime, items: [] },
  importInsightHistory: { imported: 1 },
  getInsightStatus: {
    available: true,
    shadow: false,
    running: true,
    oldestDueSeconds: 0,
    modelEnabled: false,
    modelRequestCeiling: 10,
    actionsEnabled: true,
    notificationsEnabled: true,
    voiceEnabled: true,
    reviewEnabled: true,
    serverTime: sampleTime,
  },
  updateInsightPreferences: {
    ...defaults(),
    reliability: defaultPolicy(),
    enabled: true,
    sources: ['learned'],
    clarifyDates: true,
    dailyModelLimit: 2,
    revision: 1,
  },
  refreshInsights: { queued: 1 },
  requestInsightOffer: { announcement: null },
  clearInsightHistory: { cleared: 1 },
  getInsight: sampleItem,
  getInsightEvidence: { evidence: [sampleEvidence] },
  recordInsightFeedback: { ...sampleItem, revision: 2, read: true },
  respondToInsightAlert: { ...sampleItem, revision: 2 },
  previewInsightAction: {
    id: sampleId,
    title: sampleItem.title,
    description: 'Prepare a private draft.',
    expiresAt: sampleTime,
    requiresApproval: true,
  },
  confirmInsightAction: { status: 'completed', summary: 'Draft for rehearsal' },
};
// Keep the original strict request variants available to generated clients.
// The extensions are disjoint so older requests still match exactly one variant.
const continuityInput = command.meta({
  override: ({ jsonSchema }) => {
    const variants = jsonSchema.oneOf ?? [];
    for (const variant of [...variants]) {
      const fields = variant.properties;
      const action = fields?.action;
      if (
        !fields ||
        typeof action !== 'object' ||
        (action.const !== 'settings' && action.const !== 'save_goal' && action.const !== 'situation_link')
      )
        continue;
      const extended = structuredClone(variant);
      if (action.const === 'settings') {
        for (const key of ['timeZone', 'workSchedule', 'spokenBriefings', 'briefingLength'])
          delete fields[key];
      } else if (action.const === 'situation_link') {
        const { relation, itemRevision } = fields;
        delete fields.relation;
        delete fields.itemRevision;
        extended.allOf = [
          {
            if: { properties: { relation }, required: ['relation'] },
            then: {
              properties: { decision: { const: 'confirm' }, itemRevision },
              required: ['itemRevision'],
            },
          },
        ];
      } else {
        delete fields.targetAt;
        const steps = fields.steps;
        const item = typeof steps === 'object' ? steps.items : undefined;
        if (typeof item === 'object' && !Array.isArray(item)) delete item.properties?.minutes;
      }
      variants.push({ ...extended, not: structuredClone(variant) });
    }
  },
});

// Both offering a briefing and answering an offer require the original call identifiers.
const voiceInput = input.voice.meta({
  override: ({ jsonSchema }) => {
    const call = jsonSchema.anyOf?.[0];
    if (!call?.properties) throw new Error('Voice requests must identify the call.');
    const { conversationId, sessionId } = call.properties;
    jsonSchema.type = 'object';
    jsonSchema.properties = { conversationId, sessionId };
    jsonSchema.required = call.required;
  },
});

const briefingExample = {
  provider: 'google', providerAccountId: 'work', timeZone: 'America/New_York',
  localTime: '09:00', lookbackHours: 24, weekdaysOnly: true,
};
const scheduled = { ...briefingExample, id: sampleId, status: 'scheduled' };
const followExample = {
  provider: 'google', providerAccountId: 'work', messageId: 'message1',
  expectedEmail: 'person@example.com', dueAt: '2027-01-14T16:00:00.000Z', timeZone: 'America/New_York',
};
const followed = { ...followExample, id: sampleId, status: 'waiting', checkedAt: sampleTime };
const tags = ['Insights'];
const parameters = [pathParameter('id', z.uuid())];
const paging = Object.entries(input.page.shape).map(([key, schema]) => queryParameter(key, schema));
const errors = errorResponses(400, 401, 403, 404, 409, 429, 500, 503);
const ownerRead = readSecurity.filter((s) => !('apiKeyAuth' in s));
const ownerWrite = writeSecurity.filter((s) => !('apiKeyAuth' in s));
const read = (operationId: string, summary: string, schema: z.ZodType, example?: unknown) => ({
  operationId,
  summary,
  tags,
  security: ownerRead,
  responses: { 200: jsonResponse(schema, summary, example ?? examples[operationId]), ...errors },
});
const write = (
  operationId: string,
  summary: string,
  schema: z.ZodType,
  body: z.ZodType,
  example: unknown,
) => ({
  ...read(operationId, summary, schema),
  security: ownerWrite,
  requestBody: jsonBody(body, example),
});
export const insightsHttpContract = {
  router: 'InsightsRouter',
  tags: [{ name: 'Insights', description: 'Private proactive suggestions and opt-in source access.' }],
  paths: {
    '/': {
      get: {
        ...read('listInsights', 'List eligible suggestions', feed, { items: [], nextCursor: null }),
        parameters: paging,
      },
    },
    '/planning/next': {
      post: write('recommendNextAction', 'Find a next step for the current time window',
        planning.nextResponse, planning.nextRequest, { revision: 1, availableMinutes: 20 }),
    },
    '/planning/scenario': {
      post: write('comparePlanningScenario', 'Compare a temporary change with the current forecast',
        planning.comparison, planning.compareRequest, { revision: 1, goalId: sampleId,
          scenario: { type: 'effort', step: 1, minutes: 30 } }),
    },
    '/continuity': {
      get: {
        ...read('getInsightContinuity', 'Review goals, grouped updates and learning', continuityResponse),
        parameters: Object.entries(input.scope.shape).map(([key, schema]) => queryParameter(key, schema)),
      },
      post: write(
        'updateInsightContinuity',
        'Change goals, working hours, account time zone and learning choices',
        continuityResponse,
        continuityInput,
        {
          revision: 1,
          action: 'settings',
          smartCatchUp: true,
          timeZone: 'America/New_York',
          workSchedule: [
            { day: 1, start: '08:30', end: '16:30' },
            { day: 6, start: '22:00', end: '06:00' },
          ],
        },
      ),
    },
    '/catch-up': {
      get: {
        ...read(
          'getInsightCatchUp',
          'Review new and changed items in this destination',
          z.object({
            items: z.array(item),
            remaining: count,
            checkpoint: text.nullable(),
            lastVisitAt: time.nullable(),
            asOf: time,
          }),
        ),
        parameters: Object.entries(input.scope.shape).map(([key, schema]) => queryParameter(key, schema)),
      },
    },
    '/catch-up/acknowledge': {
      post: write(
        'acknowledgeInsightCatchUp',
        'Mark an unchanged page reviewed without dismissing items',
        z.object({ reviewed: count }),
        input.acknowledge,
        { checkpoint: 'a'.repeat(64) },
      ),
    },
    '/quiet': {
      post: write(
        'explainQuietInsights',
        'Check current interruption rules and optionally preview settings without saving',
        decision.extend({ asOf: time, preview: decision.nullable() }),
        input.quietRequest,
        { preview: { toast: true } },
      ),
    },
    '/briefing': {
      get: {
        ...read('getInsightBriefing', 'Review a short briefing', feed, { items: [], nextCursor: null }),
        parameters: paging,
      },
    },
    '/mail-briefings': {
      get: read('listMailBriefings', 'List personal Inbox briefings', z.object({ items: z.array(mailBriefing) }), {
        items: [{ ...scheduled, status: 'available', checkedAt: sampleTime, unread: 3, partial: false }],
      }),
      post: {
        ...read('scheduleMailBriefing', 'Schedule a daily unread Inbox count', mailBriefing, scheduled),
        security: ownerWrite,
        description: 'Owner only. Requires active personal Insights, follow-ups and read access for a selected mailbox. Checks the preceding 12 or 24 hours at the selected local time. Counts at most 100 unread messages. A partial count is a lower bound. No message text, alerts or automatic actions. One schedule per mailbox, up to five per owner.',
        requestBody: jsonBody(briefingRequest, briefingExample),
        responses: { 200: jsonResponse(mailBriefing, 'Mail briefing scheduled', scheduled), ...errors, ...errorResponses(422, 502) },
      },
    },
    '/mail-briefings/items/{id}': {
      delete: {
        ...read('cancelMailBriefing', 'Stop a scheduled Inbox briefing', z.object({ cancelled: z.literal(true) }), { cancelled: true }),
        security: ownerWrite,
        parameters,
      },
    },
    '/mail-follow-ups': {
      get: read('listMailFollowUps', 'List personal mail follow-ups', z.object({ items: z.array(mailFollowUp) }), { items: [followed] }),
      post: {
        ...read('followMail', 'Watch one sent message for a reply', mailFollowUp, followed),
        security: ownerWrite,
        description: 'Requires owner sign-in, active Personal Insights, follow-ups and explicit read access for the selected mailbox. Choose one recipient, a sent message from the latest search and a UTC deadline within 90 days. No automatic replies. Maximum five active watches.',
        requestBody: jsonBody(followRequest, { ...followExample, version: 'v1' }),
        responses: { 200: jsonResponse(mailFollowUp, 'Mail follow-up created', followed), ...errors, ...errorResponses(422, 502) },
      },
    },
    '/mail-follow-ups/items/{id}': {
      delete: {
        ...read('cancelMailFollowUp', 'Stop checking this mail thread', z.object({ cancelled: z.literal(true) }), { cancelled: true }),
        security: ownerWrite,
        parameters,
      },
    },
    '/status': {
      get: read(
        'getInsightStatus',
        'Check worker and feature availability',
        z.object({
          available: flag,
          shadow: flag,
          serverShadow: flag.optional(),
          notificationCeiling: z.number().int().min(0).max(100).optional(),
          timedReminders: flag.optional(),
          running: flag,
          oldestDueSeconds: count.nullable(),
          modelEnabled: flag,
          modelRequestCeiling: z.number().int().min(0).max(1000),
          actionsEnabled: flag,
          notificationsEnabled: flag,
          voiceEnabled: flag,
          reviewEnabled: flag,
          continuityEnabled: flag.optional(),
          reliabilityEnabled: flag.optional(),
          automaticRemindersEnabled: flag.optional(),
          serverTime: time,
        }),
      ),
    },
    '/diagnostics': {
      get: read(
        'getInsightDiagnostics',
        'Inspect private processing status',
        z.object({
          lastSweepAt: time.nullable(),
          pending: count,
          staleLease: flag,
          modelRequests: count,
          interruptions: count,
          sources: z.array(
            z.object({ source: text, status: text, checkedAt: time, retryAt: time.nullable() }),
          ),
        }),
      ),
    },
    '/history/preview': {
      post: write(
        'previewInsightHistory',
        'Review eligible past commitments for this destination',
        z.object({
          previewId: z.uuid(),
          expiresAt: time,
          items: z.array(z.object({ id: text, title: text, summary: text, source: text, observedAt: time })),
        }),
        input.historyPreview,
        { revision: 1 },
      ),
    },
    '/history/import': {
      post: write(
        'importInsightHistory',
        'Add selected commitments to the inbox without alerts',
        z.object({ imported: count }),
        input.historyImport,
        { revision: 1, previewId: sampleId, ids: ['opaque-id'] },
      ),
    },
    '/preferences': {
      get: read('getInsightPreferences', 'Read preferences', input.preferences, {
        ...defaults(),
        reliability: defaultPolicy(),
      }),
      patch: write(
        'updateInsightPreferences',
        'Change preferences or source permissions',
        input.preferences,
        input.update,
        { revision: 0, enabled: true, sources: ['learned'], clarifyDates: true, dailyModelLimit: 2 },
      ),
    },
    '/sources': {
      get: {
        ...read(
          'listInsightSources',
          'List source bindings or only granted destinations without external discovery',
          z.object({ sources: z.array(z.object({ id: text, label: text, kind: text, description: text })) }),
          { sources: [] },
        ),
        parameters: [queryParameter('destinationsOnly', input.sourceFilter.shape.destinationsOnly)],
      },
    },
    '/refresh': {
      post: write('refreshInsights', 'Queue reconciliation', z.object({ queued: count }), input.scope, {}),
    },
    '/voice': {
      post: write(
        'requestInsightOffer',
        'Request a private voice offer or answer it in the same active call within one minute',
        z.object({
          announcement: text.nullable(),
          offerId: z.uuid().optional(),
          count: z.number().int().min(1).max(5).optional(),
          briefing: z.string().max(1200).optional(),
        }),
        voiceInput,
        { conversationId: 'conversation', sessionId: 'session' },
      ),
    },
    '/history': {
      delete: {
        ...read('clearInsightHistory', 'Clear derived history', z.object({ cleared: count })),
        security: ownerWrite,
      },
    },
    '/{id}': { get: { ...read('getInsight', 'Recheck a suggestion', item), parameters } },
    '/{id}/evidence': {
      get: {
        ...read(
          'getInsightEvidence',
          'Recheck supporting evidence',
          z.object({ evidence: z.array(evidence) }),
        ),
        parameters,
      },
    },
    '/{id}/response': {
      post: {
        ...write('respondToInsightAlert', 'Acknowledge, protect or evaluate an insight', item, reaction, {
          revision: 1,
          action: 'acknowledge',
        }),
        parameters,
      },
    },
    '/{id}/feedback': {
      post: {
        ...write('recordInsightFeedback', 'Respond to a suggestion', item, input.feedback, {
          revision: 1,
          action: 'read',
        }),
        parameters,
      },
    },
    '/{id}/actions/preview': {
      post: {
        ...write(
          'previewInsightAction',
          'Preview an operation',
          z.object({ id: z.uuid(), title: text, description: text, expiresAt: time, requiresApproval: flag }),
          input.preview,
          { revision: 1, action: 'draft' },
        ),
        parameters,
      },
    },
    '/{id}/actions': {
      post: {
        ...write(
          'confirmInsightAction',
          'Consume an approved preview once',
          z.object({ status: text, summary: text, conversationId: text.optional(), runId: text.optional() }),
          input.confirm,
          { revision: 1, previewId: 'd130b865-7083-4567-9a9c-6959c3105b76' },
        ),
        parameters,
      },
    },
  },
} satisfies HttpApiContract;
