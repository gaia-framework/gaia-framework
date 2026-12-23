import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import { errorResponses, jsonBody, jsonResponse, pathParameter, queryParameter, readSecurity, writeSecurity } from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { Strategy, Requirements, NoteKind, Assign, Cursor, Decide, Edit, Finding, Input, Key, Plan, Preset, ReplacePreset, Role, TaskSpec } from '../../../requests/subagents/AgentTeamSchemas.js';
import { SubagentIdempotencyKeyHttpSchema, subagentIds } from './SubagentSchemas.openapi.js';

const roleExample = { key: 'researcher', name: 'Researcher' };
const presetExample = { name: 'Documentation review', roles: [roleExample] };
const savedExample = { ...presetExample, revision: 1, id: '55555555-5555-4555-8555-555555555555' };
const specExample = {
  key: 'references', role: 'researcher', instructions: 'Check the cited sources.',
  acceptance: 'List any unsupported claims.', dependsOn: [],
};
const planExample = { objective: 'Verify the draft.', roles: [roleExample], tasks: [specExample] };
const taskExample = { ...specExample, revision: 1, attempts: [], state: 'ready' };
const boardExample = {
  ...planExample, rootRunId: subagentIds.parent, revision: 1, sequence: 1, status: 'active',
  limits: { maxTasks: 32, maxDependencies: 96, maxAttempts: 3, messaging: false, maxNotes: 128 },
  roles: [{ ...roleExample, bindingRevision: 1 }], tasks: [taskExample], notes: [],
};
const attemptExample = { attempt: 1, subagentId: subagentIds.worker, childRunId: subagentIds.child };

const revision = z.number().int().positive();
const limits = z.object({ maxTasks: revision, maxDependencies: revision, maxAttempts: revision, messaging: z.boolean(), maxNotes: revision, leadRequestReserve: z.number().int().nonnegative().optional() });
const attempt = z.object({
  model: z.string().optional(), fallbackReason: z.string().optional(),
  attempt: revision, subagentId: z.uuid(), childRunId: z.uuid(), status: z.string(), inputs: z.array(Input),
  revision, instructions: z.string(), prerequisites: z.array(z.object({ key: Key, revision })),
  admittedAt: z.number().optional(), completedAt: z.number().optional(), decidedAt: z.number().optional(),
  role: Key.optional(), acceptance: z.string().optional(), requirements: Requirements.optional(),
  resultTruncated: z.boolean().optional(), resultRef: z.string().optional(),
  result: z.string().optional(), decision: z.string().optional(), reason: z.string().optional(),
});
const task = TaskSpec.extend({
  pendingFallback: z.string().optional(), waitingSince: z.number().optional(), readyAt: z.number().optional(),
  revision, attempts: z.array(attempt), findings: z.array(Finding.extend({
    artifactVersions: z.array(z.object({ key: Key, version: revision })).optional(),
  })).optional(), reason: z.string().optional(),
  state: z.enum(['waiting', 'ready', 'assigned', 'review', 'blocked', 'accepted', 'abandoned', 'cancelled']),
}).meta({ id: 'AgentTeamTask' });
const board = z.object({
  coordinationVersion: revision.optional(),
  knowledge: z.array(z.object({
    rootRunId: z.uuid(), taskKey: Key, key: Key, text: z.string(),
    artifacts: z.array(z.object({ key: Key, title: z.string(), version: revision, text: z.string() })),
  })).optional(),
  rootRunId: z.uuid(), objective: z.string(), revision, sequence: revision,
  status: z.enum(['active', 'sealed', 'partial', 'complete', 'failed', 'cancelled']),
  strategy: Strategy.optional(), strictRoles: z.boolean().optional(),
  artifacts: z.array(z.object({
    key: Key, version: revision, title: z.string(), text: z.string(), mediaIds: z.array(z.uuid()),
    taskKey: Key, childRunId: z.uuid(), createdAt: z.string(),
  })).optional(),
  roles: z.array(Role.extend({ fallbackModels: z.array(z.string()).optional() })), tasks: z.array(task),
  limits,
  notes: z.array(z.object({
    id: z.uuid(), from: Key, to: Key, text: z.string(), createdAt: z.string(), deliveredAt: z.string().optional(),
    kind: NoteKind.optional(), replyTo: z.uuid().optional(), acknowledgedAt: z.string().optional(),
    senderRunId: z.uuid(), recipientRunId: z.uuid(),
  })),
}).meta({ id: 'AgentTeam' });
const preset = Preset.extend({ id: z.uuid(), revision }).meta({ id: 'AgentTeamPreset' });
const eventPage = z.object({
  items: z.array(z.object({
    sequence: revision, revision, kind: z.string(), actor: z.string(), createdAt: z.string(),
    taskKey: Key.optional(), childRunId: z.uuid().optional(), attempt: revision.optional(), reason: z.string().optional(),
  })),
  nextCursor: revision.optional(),
});
const receipt = z.object({ key: Key, revision, attempt: revision, subagentId: z.uuid(), childRunId: z.uuid() });
const errors = errorResponses(400, 401, 403, 404, 409, 429, 500);
const root = pathParameter('runId', z.uuid());
const taskKey = pathParameter('key', Key);
const header = SubagentIdempotencyKeyHttpSchema;
const tags = ['Agent Teams'];

export const agentTeamsContract: HttpApiContract = {
  router: 'AgentTeamsRouter',
  tags: [{ name: 'Agent Teams', description: 'Opt-in, owner-scoped collaboration using ordinary subagent Runs.' }],
  paths: {
    '/': {
      get: {
        operationId: 'getAgentTeams', summary: 'Get team availability and reusable role presets', security: readSecurity, tags,
        responses: { 200: jsonResponse(z.object({ coordinationVersion: revision.optional(), enabled: z.boolean(), messaging: z.boolean(), limits: limits.optional(), presets: z.array(preset) }), 'Owner settings', { enabled: true, messaging: false, limits: boardExample.limits, presets: [savedExample] }), ...errors },
      },
      post: {
        operationId: 'createTeamPreset', summary: 'Create a reusable team', security: writeSecurity, tags,
        parameters: [header], requestBody: jsonBody(Preset, presetExample), responses: { 201: jsonResponse(preset, 'Saved preset', savedExample), ...errors },
      },
    },
    '/{id}': {
      parameters: [pathParameter('id', z.uuid())],
      put: {
        operationId: 'replaceTeamPreset', summary: 'Update a preset at the specified revision', tags, security: writeSecurity,
        parameters: [header], requestBody: jsonBody(ReplacePreset, { ...presetExample, expectedRevision: 1 }), responses: { 200: jsonResponse(preset, 'Updated preset', { ...savedExample, revision: 2 }), ...errors },
      },
      delete: {
        operationId: 'deleteTeamPreset', summary: 'Remove a reusable preset', tags, security: writeSecurity,
        parameters: [header, queryParameter('expectedRevision', revision, 'Current preset revision', true)],
        responses: { 204: { description: 'Preset removed' }, ...errors },
      },
    },
  },
};

export const teamRunPaths: ZodOpenApiPathsObject = {
  '/{runId}/team': {
    parameters: [root],
    get: {
      operationId: 'getAgentTeam', summary: 'Read the plan, task states and event position', security: readSecurity, tags,
      responses: { 200: jsonResponse(board, 'Current plan', boardExample), ...errors },
    },
    post: {
      operationId: 'planAgentTeam', summary: 'Plan work without admitting any child Runs', security: writeSecurity, tags,
      parameters: [header], requestBody: jsonBody(Plan, planExample), responses: { 201: jsonResponse(board, 'Created plan', boardExample), ...errors },
    },
  },
  '/{runId}/team/edits': {
    parameters: [root],
    post: {
      operationId: 'editAgentTeam', summary: 'Apply a revision-checked plan edit', tags, security: writeSecurity,
      parameters: [header], requestBody: jsonBody(Edit, { expectedRevision: 1, tasks: [specExample] }), responses: { 200: jsonResponse(board, 'Revised plan', { ...boardExample, revision: 2, sequence: 2 }), ...errors },
    },
  },
  '/{runId}/team/tasks/{key}': {
    parameters: [root, taskKey],
    get: {
      operationId: 'getTeamTask', summary: 'Read a task and its assignment history', tags, security: readSecurity,
      responses: { 200: jsonResponse(task, 'Task details', taskExample), ...errors },
    },
  },
  '/{runId}/team/tasks/{key}/attempts': {
    parameters: [root, taskKey],
    post: {
      operationId: 'assignTeamTask', summary: 'Assign ready work to a specialist', security: writeSecurity, tags,
      parameters: [header], requestBody: jsonBody(Assign, { expectedTaskRevision: 1, expectedBindingRevision: 1, inputs: [] }), responses: { 202: jsonResponse(receipt, 'Accepted child Run', { ...attemptExample, key: specExample.key, revision: 2 }), ...errors },
    },
  },
  '/{runId}/team/tasks/{key}/decisions': {
    parameters: [root, taskKey],
    post: {
      operationId: 'decideTeamTask', summary: 'Review a task without approving tool calls', security: writeSecurity, tags,
      parameters: [header], requestBody: jsonBody(Decide, { expectedTaskRevision: 3, attempt: 1, childRunId: subagentIds.child, decision: 'accept', reason: 'All sources verified.' }), responses: { 200: jsonResponse(board, 'Updated plan', { ...boardExample, revision: 2, sequence: 2 }), ...errors },
    },
  },
  '/{runId}/team/events': {
    parameters: [root],
    get: {
      operationId: 'getTeamEvents', summary: 'Read team changes in sequence order', tags, security: readSecurity,
      parameters: [queryParameter('after', Cursor.shape.after), queryParameter('limit', Cursor.shape.limit)],
      responses: { 200: jsonResponse(eventPage, 'Board events', { items: [{ sequence: 1, revision: 1, kind: 'plan', actor: 'lead', createdAt: '2026-10-18T11:30:00.000Z' }] }), ...errors },
    },
  },
};
