import { z } from 'zod';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import {
  workflowDefinitionSchema,
  workflowDraftSchema,
  resourceBindingsSchema,
  withinBudget,
} from '../../../domain/WorkflowValidation.js';
import * as samples from '../openapi/WorkflowExamples.js';

const identifier = z.string().min(1).max(160);
export const catalogQuery = z.strictObject({
  conversationId: identifier.optional(),
  projectId: identifier.optional(),
  cursor: z.string().min(1).max(200).optional(),
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(250).optional(),
});
const jsonObject = z.record(z.string(), z.json());
export const graph = workflowDefinitionSchema.meta({ id: 'WorkflowGraphV1', examples: [samples.graph] });

export const draft = workflowDraftSchema.meta({ id: 'WorkflowEditableGraphV1' });
export const draftUpdate = z.union([
  draft,
  z.strictObject({ definition: draft, resourceBindings: resourceBindingsSchema }),
]);
export const create = z.strictObject({
  name: z.string().trim().min(1).max(160),
  projectId: identifier.optional(),
  draft: draft.optional(),
  resourceBindings: resourceBindingsSchema.optional(),
});
export const edit = z.strictObject({
  name: z.string().trim().min(1).max(160).optional(),
  status: z.literal('archived').optional(),
});
export const validation = z.strictObject({ draft: z.json(), resourceBindings: resourceBindingsSchema.optional() });
export const publish = z.strictObject({ revision: z.number().int().positive() });
export const start = z.strictObject({
  version: z.number().int().positive().optional(),
  input: z.json().optional(),
  runtimeProfile: identifier.optional(),
  conversationId: identifier.optional(),
});
export const emptyCommand = z.strictObject({});
export const decision = z.strictObject({ stepId: identifier, decision: z.enum(['approve', 'reject']) });
export const resolution = z.union([
  z.strictObject({
    stepId: identifier,
    outcome: z.enum(['completed', 'failed']),
    evidence: z.string().trim().min(1).max(4000),
    output: z.json().optional(),
  }),
  z.strictObject({
    stepId: identifier,
    outcome: z.literal('repeat'),
    evidence: z.string().trim().min(1).max(4000),
    acknowledgeDuplicateRisk: z.literal(true),
  }),
]);
export const approvalDecision = z.strictObject({ decision: z.enum(['approve', 'reject']), requestHash: identifier });
export const bindingSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('watcher'), id: identifier, mode: z.enum(['per-match', 'per-item']).optional() }),
  z.strictObject({
    kind: z.literal('schedule'),
    recurrenceRule: z.string().min(1).max(150),
    timezone: z.string().min(1).max(120),
    catchUpLimit: z.number().int().min(1).max(32).optional(),
  }),
  z.strictObject({
    kind: z.literal('device_event'),
    id: identifier,
    event: identifier,
    streamKey: identifier.optional(),
  }),
  z.strictObject({ kind: z.literal('webhook'), id: identifier }),
  z.strictObject({
    kind: z.literal('github_webhook'),
    installationId: z.string().regex(/^[1-9]\d{0,19}$/),
    repositoryId: z.string().regex(/^[1-9]\d{0,19}$/),
    repository: z
      .string()
      .regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/)
      .max(210),
    event: z.literal('pull_request'),
    action: identifier.optional(),
  }),
]);
export const bindingInput = z.strictObject({
  version: z.number().int().positive(),
  source: bindingSource,
  runtimeProfile: identifier.optional(),
  mapping: z.record(z.string(), z.array(z.string().max(256)).max(32)).optional(),
});
export const bindingChange = z.strictObject({ status: z.enum(['active', 'paused']) });
export const openObject = jsonObject;
const page = {
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).max(1024).optional(),
  projectId: identifier.optional(),
};
export const workflowsQuery = z.strictObject({
  ...page,
  status: z.enum(['active', 'archived']).optional(),
  search: z.string().trim().max(160).optional(),
});
export const executionsQuery = z.strictObject({
  ...page,
  status: z
    .enum(['pending', 'running', 'waiting', 'cancelling', 'needs_attention', 'completed', 'failed', 'cancelled'])
    .optional(),
  workflowId: identifier.optional(),
  parentExecutionId: identifier.optional(),
  since: z.iso.datetime().optional(),
  until: z.iso.datetime().optional(),
});

export const portableTemplate = z
  .strictObject({
    format: z.literal('gaia.workflow.template'),
    formatVersion: z.literal(1),
    name: z.string().trim().min(1).max(160),
    definition: graph,
    slots: z
      .array(
        z.strictObject({
          id: identifier,
          label: z.string().max(4096),
          type: z.enum(['string', 'number', 'json']),
          path: z.array(z.string().max(256)).min(1).max(96),
        }),
      )
      .max(512),
  })
  .meta({ id: 'PortableWorkflowTemplate', examples: [samples.template] });
export const templateImport = z.strictObject({
  template: portableTemplate,
  bindings: jsonObject,
  name: z.string().trim().min(1).max(160).optional(),
  projectId: identifier.optional(),
});

export function parse<T>(schema: z.ZodType<T>, value: unknown, maximumBytes?: number): T {
  if (!withinBudget(value, maximumBytes)) throw new AppError(400, 'Workflow request exceeds the JSON bounds');
  const result = schema.safeParse(value);
  if (result.success) return result.data;

  throw new AppError(400, 'Invalid workflow request', {
    details: result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  });
}
