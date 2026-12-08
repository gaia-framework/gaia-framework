import { z } from 'zod';
import { resourceBindingsSchema } from '../../../domain/WorkflowValidation.js';
import { graph, draft, bindingSource } from '../requests/WorkflowRequests.js';
import * as sample from './WorkflowExamples.js';

const time = z.iso.datetime();
const id = z.string();
const count = z.number().int();
const value = z.json();
export const workflow = z
  .object({
    id,
    userId: id,
    projectId: id.nullable(),
    name: id,
    draft,
    resourceBindings: resourceBindingsSchema.optional(),
    revision: count,
    publishedVersion: count.nullable(),
    status: z.enum(['active', 'archived']),
    createdAt: time,
    updatedAt: time,
  })
  .meta({ id: 'WorkflowDefinitionResource', examples: [sample.workflow] });
export const version = z
  .object({
    id,
    workflowId: id,
    version: count,
    definition: graph,
    resourceBindings: resourceBindingsSchema.optional(),
    semanticHash: id,
    createdAt: time,
  })
  .meta({ id: 'WorkflowPublishedVersion', examples: [sample.version] });
export const execution = z
  .object({
    id,
    workflowId: id,
    userId: id,
    projectId: id.nullable(),
    conversationId: id.nullable(),
    version: count,
    runtimeProfile: id,
    runtimeKind: z.enum(['native', 'temporal']),
    runtimeDeploymentId: id.nullable(),
    interpreterVersion: z.literal(1),
    rerunOfExecutionId: id.nullable().optional(),
    parentExecutionId: id.nullable().optional(),
    parentStepId: id.nullable().optional(),
    rootExecutionId: id.nullable().optional(),
    branchKey: id.nullable().optional(),
    depth: count.optional(),
    runtimeHold: z.boolean().optional(),
    historyPrunedAt: time.nullable().optional(),
    firstAvailableSequence: count.optional(),
    binding: z.object({ id, generation: count, sourceId: id, eventId: id, watcherCheckId: id.optional() }).optional(),
    input: value,
    output: value,
    status: z.enum([
      'pending',
      'running',
      'waiting',
      'cancelling',
      'needs_attention',
      'completed',
      'failed',
      'cancelled',
    ]),
    reason: id.nullable(),
    currentNodeId: id.nullable(),
    cancelRequested: z.boolean(),
    createdAt: time,
    updatedAt: time,
    deadline: time,
    sequence: count,
    contextScope: z.object({
      version: z.literal(1),
      projectId: id.nullable(),
      mode: z.enum(['default', 'project-only']),
    }),
  })
  .meta({ id: 'WorkflowExecution', examples: [sample.execution] });
export const step = z
  .object({
    id,
    executionId: id,
    nodeId: id,
    kind: id,
    status: id,
    mappedInput: value.optional(),
    output: value,
    operationId: id,
    occurrence: count.optional(),
    supersedesOccurrenceId: id.nullable().optional(),
    supersededByOccurrenceId: id.nullable().optional(),
    effectPhase: z.enum(['unstarted', 'dispatched', 'settled']),
    attempts: count,
    reference: id.nullable(),
    dueAt: time.nullable(),
    createdAt: time,
    updatedAt: time,
  })
  .meta({ id: 'WorkflowStep', examples: [sample.step] });
export const event = z
  .object({ executionId: id, sequence: count, type: id, stepId: id.nullable(), payload: value, createdAt: time })
  .meta({ id: 'WorkflowExecutionEvent', examples: [sample.event] });
export const binding = z
  .object({
    id,
    workflowId: id,
    userId: id,
    version: count,
    source: bindingSource,
    mapping: z.record(id, z.array(id)),
    runtimeProfile: id,
    generation: count,
    status: z.enum(['active', 'paused', 'retired', 'needs_attention']),
    cursor: count,
    readyAt: time.nullable(),
    createdAt: time,
    updatedAt: time,
    lastError: id.nullable(),
  })
  .meta({ id: 'WorkflowTriggerBinding', examples: [sample.binding] });
export const diagnostic = z.object({ path: id, nodeId: id.optional(), message: id });
export const approval = z
  .object({
    id,
    workflowRunId: id,
    stepId: id,
    status: id,
    name: id,
    argumentsPreview: value,
    requestHash: id,
    expiresAt: time.nullable().optional(),
    decisionReceiptId: id.nullable().optional(),
    target: z
      .object({
        registrationId: id,
        accountId: id.optional(),
        deviceId: id.optional(),
        grantFingerprint: id.optional(),
      })
      .nullable()
      .optional(),
  })
  .meta({ id: 'WorkflowOperationApproval', examples: [sample.approval] });
export const command = z
  .object({ id, executionId: id, kind: z.enum(['cancel', 'signal', 'resolve']), payload: value, createdAt: time })
  .meta({ id: 'WorkflowCommand', examples: [sample.responses.cancelWorkflowExecution.command] });
export const capabilities = z.object({
  schemaVersions: z.array(count),
  nodeKinds: z.array(id),
  defaultProfile: id,
  runtimeProfiles: z.array(
    z.object({ id, engine: z.enum(['native', 'temporal']), acceptingNewExecutions: z.boolean().optional() }),
  ),
  nextCursor: id.nullable().optional(),
  discovery: z
    .object({
      devices: id,
      githubInstallations: id.optional(),
      spotifyAccounts: id.optional(),
      mcpConnections: id.optional(),
    })
    .optional(),
  functions: z.array(
    z.object({
      name: id,
      description: id.optional(),
      parameters: z.record(id, value).optional(),
      outputSchema: z.record(id, value).optional(),
      registrationId: id.optional(),
      accountSource: z.enum(['github-installation', 'spotify-account', 'mcp-connection', 'manual']).optional(),
      approvalMode: z.enum(['allow', 'always', 'conditional']).optional(),
    }),
  ),
});
