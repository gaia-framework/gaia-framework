import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolSpec } from '../../../src/core/infrastructure/ai/tools/base/ToolSpec.js';
import type { LLMProviderFactoryRegistration } from '../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { LLMResponseOptions } from '../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { LLMExecutionEvent } from '../../../src/core/domain/models/messages/MessageEvent.js';
import type {
  ApprovalAwareToolCallCoordinator,
  ProviderToolCall,
} from '../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';

export const workflowModel = 'workflow-fixture/author';
export const inventoryFunction = 'lookup_fixture_inventory';
export const fixtureSKU = 'TEMP-SENSOR';
const expectedStock = { sku: fixtureSKU, quantity: 17, warehouse: 'North' };
export const stockGraph: RunApprovalJsonValue = {
  schemaVersion: 1,
  entry: 'stock',
  nodes: [
    {
      id: 'stock',
      kind: 'tool',
      function: { kind: 'registered', name: inventoryFunction },
      arguments: { sku: { from: 'input', path: ['sku'] } },
    },
    { id: 'out', kind: 'output', value: { from: 'step', nodeId: 'stock' } },
  ],
  edges: [{ id: 'stock-result', from: 'stock', outcome: 'success', to: 'out' }],
};

export async function createInventoryTool(dir: string): Promise<ToolSpec> {
  const path = join(dir, 'workflow-inventory.json');
  await writeFile(path, JSON.stringify([expectedStock]), { flag: 'wx' });
  return {
    id: 'workflow_fixture_inventory',
    description: 'Reads stock in the isolated test warehouse.',
    isEnabled: true,
    functions: [
      {
        schema: {
          name: inventoryFunction,
          description: 'Look up the current quantity at the warehouse for one SKU.',
          parameters: {
            type: 'object',
            properties: { sku: { type: 'string' } },
            required: ['sku'],
            additionalProperties: false,
          },
        },
        outputSchema: { type: 'object', properties: { sku: { type: 'string' }, quantity: { type: 'number' } } },
        handler: async (args: unknown) => {
          assert(args && typeof args === 'object' && 'sku' in args && typeof args.sku === 'string');
          const stock: (typeof expectedStock)[] = JSON.parse(await readFile(path, 'utf8'));
          return stock.find((r) => r.sku === args.sku) ?? null;
        },
      },
    ],
  };
}

type Action = 'draft' | 'publish' | 'read-edit' | 'edit';

export const designerLabel = 'Review inventory inputs';
export const chatLabel = 'Return reviewed inventory';

function jsonObject(value: RunApprovalJsonValue | undefined): Record<string, RunApprovalJsonValue> {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}

function updateReadDraft(value: RunApprovalJsonValue, runId: string): ProviderToolCall {
  const read = jsonObject(typeof value === 'string' ? JSON.parse(value) as RunApprovalJsonValue : value);
  assert.equal(typeof read.id, 'string');
  assert.equal(typeof read.revision, 'number');
  const draft = jsonObject(read.draft);
  assert(Array.isArray(draft.nodes));
  const current = draft.nodes.map(jsonObject);
  assert(current.some((node) => node.label === designerLabel), 'Chat must see the saved designer label');
  const nodes = current.map((node) => node.id === 'out' ? { ...node, label: chatLabel } : node);
  return {
    providerCallId: 'workflow-update-' + runId,
    toolName: 'update_workflow',
    arguments: { workflowId: read.id, revision: read.revision, draft: { ...draft, nodes } },
  };
}

function requestedCall(options: LLMResponseOptions): { action: Action; call: ProviderToolCall } {
  const user = [...options.messages].reverse().find((m) => m.role === 'user');
  const text = user?.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join(' ') ?? '';
  const publish = /Publish workflow ([a-f0-9-]{36}) at revision (\d+)/i.exec(text);
  const id = 'workflow-author-' + options.runId;
  const edit = /^Update workflow ([a-f0-9-]{36}) after the designer save\.$/i.exec(text);
  if (edit)
    return {
      action: 'read-edit',
      call: { providerCallId: id, toolName: 'get_workflow', arguments: { workflowId: edit[1] } },
    };
  if (publish)
    return {
      action: 'publish',
      call: {
        providerCallId: id,
        toolName: 'publish_workflow',
        arguments: { workflowId: publish[1], revision: Number(publish[2]) },
      },
    };
  assert(
    text.includes('Create a workflow to look up stock for a SKU at the warehouse.'),
    'Unexpected fixture chat request',
  );
  return {
    action: 'draft',
    call: {
      providerCallId: id,
      toolName: 'create_workflow',
      arguments: { name: 'Warehouse inventory lookup', draft: stockGraph },
    },
  };
}
function freshCallBatch(options: LLMResponseOptions) {
  const { action, call } = requestedCall(options);
  return { continuation: action, calls: [call] };
}

async function* author(
  coordinator: ApprovalAwareToolCallCoordinator<Action>,
  options: LLMResponseOptions,
  next?: ProviderToolCall,
): AsyncGenerator<LLMExecutionEvent> {
  const context = options.toolExecutionContext;
  assert(context && options.runId, 'Workflow authoring must enter through the GAIA Run engine');
  const selectedTools = options.tools ?? [];
  const common = { model: options.model, selectedTools, context, abortSignal: options.abortSignal };
  const stream = options.approvalResumeCheckpoint && !next
    ? coordinator.resume({ ...common, checkpoint: options.approvalResumeCheckpoint })
    : coordinator.execute({
        ...common,
        runId: options.runId,
        userId: options.userId,
        baseMessageCount: options.messages.length,
        ...(next ? { continuation: 'edit' as const, calls: [next] } : freshCallBatch(options)),
      });
  for await (const item of stream) {
    if (item.kind === 'approval_required') {
      yield item.event;
      return;
    }
    if (item.kind === 'tool_invocation') {
      yield {
        event: 'message.tool_invocation.updated',
        type: 'message.tool_invocation.updated',
        toolInvocation: item.toolInvocation,
      };
      continue;
    }
    if (item.continuation === 'read-edit') {
      assert.equal(item.outcomes[0].status, 'completed');
      yield* author(coordinator, options, updateReadDraft(item.outcomes[0].output, options.runId));
      return;
    }
    yield {
      event: 'message.completed',
      type: 'message.completed',
      message: {
        role: 'assistant',
        conversationId: options.conversationId ?? undefined,
        content: [
          { type: 'text', text: JSON.stringify(item.outcomes.map((o) => ({ status: o.status, output: o.output }))) },
        ],
      },
    };
  }
}
export const authoringProvider: LLMProviderFactoryRegistration<Action> = {
  id: 'workflow-fixture',
  toolApprovals: {
    continuationCodec: {
      version: 1,
      encode: (action) => [action],
      decode: (data) => {
        const [action] = data;
        assert(action === 'draft' || action === 'publish' || action === 'read-edit' || action === 'edit');
        return action;
      },
    },
  },
  create: ({ toolCalls }) => ({
    id: 'workflow-fixture',
    isValidModel: async (model) => model === workflowModel,
    getModels: async () => [
      {
        id: workflowModel,
        provider: 'workflow-fixture',
        providerModel: 'author',
        displayName: 'Fixture workflow author',
        type: 'llm',
        supportsTools: true,
        maxContextLength: 8192,
      },
    ],
    getResponse: async (options) => {
      for await (const event of author(toolCalls, options)) {
        if (event.event === 'approval.required')
          throw new Error('The synchronous model call cannot pause on publication');
        if (event.event === 'message.completed' && 'message' in event && event.message) return event.message;
      }
      throw new Error('Workflow author returned no message');
    },
    getResponseEvents: (options) => author(toolCalls, options),
  }),
};
