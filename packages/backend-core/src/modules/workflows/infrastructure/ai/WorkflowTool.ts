import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { BaseTool } from '../../../../core/infrastructure/ai/tools/base/BaseTool.js';
import type { ToolFunctionSpec } from '../../../../core/infrastructure/ai/tools/base/ToolSpec.js';
import type { FunctionToolSchema } from '../../../../core/domain/models/tools/schemas/FunctionToolSchema.js';
import type { ToolExecutionContext } from '../../../../core/domain/models/tools/ToolExecutionContext.js';
import { MemoryActionService } from '../../../../core/application/services/memory/MemoryActionService.js';
import { WorkflowService, parseWorkflowDraft } from '../../application/WorkflowService.js';

import { resourceBindingsSchema } from '../../domain/WorkflowValidation.js';
import { WorkflowError } from '../../domain/Workflow.js';
import { WorkflowBindingService } from '../triggers/WorkflowBindingService.js';

const identifier = z.string().min(1).max(160);
const byWorkflow = z.strictObject({ workflowId: identifier });
const byExecution = z.strictObject({ executionId: identifier });
const revision = z.number().int().positive();
const graph = z
  .object({
    schemaVersion: z.literal(1),
    entry: z.string(),
    nodes: z.array(z.record(z.string(), z.unknown())),
    edges: z.array(z.strictObject({ id: identifier, from: identifier, outcome: identifier, to: identifier })),
  })
  .passthrough()
  .describe(
    'Portable workflow object. Nodes have id and kind. Use output.value, transform.value, condition.when, timer.delayMs, decision.prompt, tool.function and arguments, device.action and deviceId, agent.prompt, or notification.title and body. Expressions use {literal:value}, {from:"input",path:["field"]}, {from:"step",nodeId:"prior",path:[]}, or {op:"eq",args:[a,b]}. Outgoing ports are success, true/false, or approve/reject/timeout. Keep node IDs and layout stable across edits.',
  );
const byDraft = byWorkflow.extend({ revision });
const source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('watcher'), id: identifier, mode: z.enum(['per-match', 'per-item']).optional() }),
  z.strictObject({
    kind: z.literal('schedule'),
    recurrenceRule: identifier,
    timezone: identifier,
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
      .max(200)
      .regex(/^[\w.-]+\/[\w.-]+$/),
    event: z.literal('pull_request'),
    action: z
      .string()
      .regex(/^[a-z_]{1,40}$/)
      .optional(),
  }),
]);
type Caller = { owner: string; projectId: string | null; conversationId?: string; context?: ToolExecutionContext };
function requireCaller(owner: string, conversationId?: string, context?: ToolExecutionContext): Caller {
  if (context && (context.userId !== owner || (context.conversation?.id && context.conversation.id !== conversationId)))
    throw new WorkflowError(403, 'workflow_context_mismatch', 'Invalid workflow tool execution context');
  return { owner, conversationId, projectId: context?.contextScope?.projectId ?? null, context };
}
function checkProject(projectId: string | null, caller: Caller) {
  if (projectId !== caller.projectId)
    throw new WorkflowError(404, 'workflow_not_found', 'Workflow resource not found in this conversation');
}
function operation(c: Caller, action: string, resource: string) {
  const call = c.context?.invocation;
  const stable =
    call?.toolInvocationId ??
    (c.context?.runId && call?.providerToolCallId ? c.context.runId + ':' + call.providerToolCallId : undefined);
  if (!stable)
    throw new WorkflowError(
      409,
      'workflow_invocation_required',
      'Durable tool invocation identity is required for this action',
    );
  return (
    'chat:' +
    action +
    ':' +
    createHash('sha256')
      .update(JSON.stringify([resource, stable]))
      .digest('hex')
  );
}
function spec<T>(
  name: string,
  description: string,
  args: z.ZodType<T>,
  run: (data: T, caller: Caller) => Promise<unknown> | unknown,
  confirm = false,
): ToolFunctionSpec {
  const { $schema: _, ...parameters } = z.toJSONSchema(args, { io: 'input', unrepresentable: 'any' });
  return {
    schema: { name, description, parameters: parameters as FunctionToolSchema['parameters'] },
    ...(confirm
      ? {
          approval: {
            mode: 'always' as const,
            mandatory: true,
            preview: 'exact' as const,
            approvalCategory: 'automation',
            summary: description,
          },
        }
      : {}),
    handler: (raw: unknown, user: string, conversation?: string, context?: ToolExecutionContext) =>
      run(args.parse(raw), requireCaller(user, conversation, context)),
  };
}
@injectable()
export class WorkflowTool extends BaseTool {
  id = 'workflows';
  description = 'Design workflows, manage published automations and inspect their executions.';

  constructor(
    @inject(WorkflowService) private readonly service: WorkflowService,
    @inject(WorkflowBindingService) private readonly bindings: WorkflowBindingService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(MemoryActionService) private readonly memoryActions?: MemoryActionService,
  ) {
    super();
  }

  getEnabledOverride() {
    return this.config.getOptionalBoolean('workflows.enabled') === false ? false : undefined;
  }

  private async owned(c: Caller, id: string) {
    const workflow = await this.service.get(c.owner, id);
    checkProject(workflow.projectId, c);
    return workflow;
  }

  private async execution(c: Caller, id: string) {
    const execution = await this.service.execution(c.owner, id);
    checkProject(execution.projectId, c);
    return execution;
  }

  private async draftReceipt(workflow: Awaited<ReturnType<WorkflowService['get']>>) {
    return {
      workflowId: workflow.id,
      revision: workflow.revision,
      name: workflow.name,
      validation: await this.service.validateDraft(workflow.userId, workflow.id, workflow.draft),
      designerPath: '/workflows/' + workflow.id,
    };
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      spec(
        'create_workflow',
        'Create a private editable workflow draft in this conversation’s project.',
        z.strictObject({
          name: z.string().min(1).max(160),
          procedureMemoryId: z.uuid().optional(),
          draft: graph,
          resourceBindings: resourceBindingsSchema.optional(),
        }),
        async (data, c) => {
          const payload = { name:data.name,projectId:c.projectId,draft:parseWorkflowDraft(data.draft),
            ...(data.resourceBindings && { resourceBindings:data.resourceBindings }) };
          const workflow = data.procedureMemoryId ? await this.memoryActions!.activate({
            userId:c.owner,conversationId:c.conversationId,context:c.context,memoryId:data.procedureMemoryId,kind:'workflow_draft',payload,
            create:id => this.service.create(c.owner,payload,id),
            read: async id => {
              try {
                return await this.service.get(c.owner,id);
              } catch (error) {
                if (error instanceof WorkflowError && error.status === 404) return null;
                throw error;
              }
            },
          }) : await this.service.create(c.owner,payload);
          return this.draftReceipt(workflow);
        },
      ),
      spec(
        'list_workflows',
        'List workflow names and revisions in this conversation’s project.',
        z.strictObject({}),
        async (_, c) =>
          (await this.service.list(c.owner))
            .filter((w) => w.projectId === c.projectId)
            .map(({ id, name, status, revision, publishedVersion }) => ({
              id,
              name,
              status,
              revision,
              publishedVersion,
            })),
      ),
      spec('get_workflow', 'Read the current editable workflow draft.', byWorkflow, (d, c) =>
        this.owned(c, d.workflowId),
      ),
      spec(
        'update_workflow',
        'Save an edited workflow draft using the revision you read.',
        byDraft.extend({ draft: graph, resourceBindings: resourceBindingsSchema.optional() }),
        async (d, c) => {
          await this.owned(c, d.workflowId);
          return this.draftReceipt(
            await this.service.saveDraft(
              c.owner,
              d.workflowId,
              d.revision,
              parseWorkflowDraft(d.draft),
              d.resourceBindings,
            ),
          );
        },
      ),
      spec(
        'validate_workflow',
        'Validate a draft without running its steps.',
        z.strictObject({
          workflowId: identifier.optional(),
          draft: graph,
          resourceBindings: resourceBindingsSchema.optional(),
        }),
        async (d, c) => {
          if (!d.workflowId) return this.service.validateCandidate(c.owner, c.projectId, d.draft, d.resourceBindings);
          await this.owned(c, d.workflowId);
          return this.service.validateDraft(c.owner, d.workflowId, d.draft, d.resourceBindings);
        },
      ),
      spec(
        'publish_workflow',
        'Publish this exact workflow draft revision.',
        byDraft,
        async (d, c) => {
          await this.owned(c, d.workflowId);
          return this.service.publish(c.owner, d.workflowId, d.revision, operation(c, 'publish', d.workflowId));
        },
        true,
      ),
      spec(
        'start_workflow',
        'Start one execution of this published workflow version.',
        byWorkflow.extend({
          version: revision,
          input: z
            .union([z.record(z.string(), z.unknown()), z.array(z.unknown()), z.string(), z.number(), z.boolean(), z.null()])
            .optional(),
          runtimeProfile: identifier.optional(),
        }),
        async (d, c) => {
          await this.owned(c, d.workflowId);
          return this.service.start(
            c.owner,
            d.workflowId,
            {
              version: d.version,
              input: d.input === undefined ? {} : d.input,
              ...(c.conversationId ? { conversationId: c.conversationId } : {}),
              ...(d.runtimeProfile ? { runtimeProfile: d.runtimeProfile } : {}),
            },
            operation(c, 'start', d.workflowId),
          );
        },
        true,
      ),
      spec(
        'get_workflow_execution',
        'Inspect execution status, step outcomes and pending approvals.',
        byExecution,
        async (d, c) => {
          const execution = await this.execution(c, d.executionId);
          return { execution, steps: await this.service.steps(c.owner, execution.id) };
        },
      ),
      spec(
        'cancel_workflow_execution',
        'Request cancellation of this workflow execution.',
        byExecution,
        async (d, c) => {
          await this.execution(c, d.executionId);
          return this.service.cancel(c.owner, d.executionId, operation(c, 'cancel', d.executionId));
        },
        true,
      ),
      ...this.bindingTools(),
    ];
  }

  private bindingTools(): ToolFunctionSpec[] {
    const binding = byWorkflow.extend({ bindingId: identifier });
    return [
      spec(
        'list_workflow_bindings',
        'List the triggers attached to this published workflow.',
        byWorkflow,
        async (d, c) => {
          await this.owned(c, d.workflowId);
          return this.bindings.list(c.owner, d.workflowId);
        },
      ),
      spec(
        'create_workflow_binding',
        'Activate an automatic trigger for this pinned workflow version.',
        byWorkflow.extend({
          version: revision,
          source,
          runtimeProfile: identifier.optional(),
          mapping: z.record(identifier, z.array(identifier)).optional(),
        }),
        async (d, c) => {
          await this.owned(c, d.workflowId);
          return this.bindings.create(c.owner, d.workflowId, d, operation(c, 'bind', d.workflowId));
        },
        true,
      ),
      spec(
        'set_workflow_binding_state',
        'Change whether this workflow trigger admits future executions.',
        binding.extend({ status: z.enum(['active', 'paused', 'retired']) }),
        async (d, c) => {
          await this.owned(c, d.workflowId);
          return this.bindings.setState(c.owner, d.workflowId, d.bindingId, d.status);
        },
        true,
      ),
    ];
  }
}
