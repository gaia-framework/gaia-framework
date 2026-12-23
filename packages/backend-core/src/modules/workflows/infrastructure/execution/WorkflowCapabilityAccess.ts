import { Ajv } from 'ajv';
import { fullFormats } from 'ajv-formats/dist/formats.js';
import type { ConnectedDeviceAppService } from '../../../devices/application/services/ConnectedDeviceAppService.js';
import { valueSchema } from '../../domain/WorkflowValidation.js';
import { z } from 'zod';
import type { ConfigService } from '@gaia-framework/config';
import type { ConversationAppService } from '../../../../core/application/services/conversations/ConversationAppService.js';
import type { ContextScope } from '../../../../core/domain/models/projects/ContextScope.js';
import type { RunApprovalJsonValue } from '../../../../core/domain/models/runs/RunApproval.js';
import type { ContextScopeResolver } from '../../../../core/domain/ports/services/ContextScopeResolver.js';
import type { AssistantService } from '../../../../core/domain/services/assistants/AssistantService.js';
import type { ModelService } from '../../../../core/domain/services/models/ModelService.js';
import { ToolArgumentDisplayService } from '../../../../core/domain/services/tools/ToolArgumentDisplayService.js';
import type { ToolRegistry } from '../../../../core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { resolveToolApprovalPolicy } from '../../../../core/infrastructure/services/runs/approval/resolveToolApprovalPolicy.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { WorkflowEffectCommand } from '../../application/WorkflowEffects.js';
import type { WorkflowNode } from '../../domain/Workflow.js';

export interface CapabilityServices {
  config: ConfigService;
  scopes: ContextScopeResolver;
  conversations: ConversationAppService;
  assistants: AssistantService;
  models: ModelService;
  devices?: Pick<ConnectedDeviceAppService, 'getDevice'>;
  registry: ToolRegistry;
}

const record = z.record(z.string(), z.unknown());
export const toolInput = z.object({
  name: z.string().min(1),
  arguments: record,
  accountSlot: z.string().optional(),
  requireApproval: z.boolean().optional(),
});
export const agentInput = z.object({
  prompt: z.string().min(1),
  model: z.string().optional(),
  assistantId: z.string().optional(),
  teamId: z.uuid().optional(),
  teamRevision: z.number().int().positive().optional(),
  tools: z.array(z.string()).default([]),
  resultSchema: valueSchema.optional(),
});
const deviceInput = z.object({ deviceId: z.string().min(1), action: z.string().min(1), arguments: record });

export class WorkflowCapabilityAccess {
  private readonly validator = new Ajv({
    strict: false,
    logger: false,
    ownProperties: true,
    formats: fullFormats,
    addUsedSchema: false,
  });
  private readonly display = new ToolArgumentDisplayService();

  constructor(readonly services: CapabilityServices) {}

  assertWritesEnabled(): void {
    if (this.services.config.getOptionalBoolean('workflows.suspendExternalWrites') === true) {
      throw new AppError(409, 'Workflow actions are suspended by the operator.', {
        code: 'workflow_external_writes_suspended',
      });
    }
  }

  async captureScope(ownerId: string, projectId?: string, conversationId?: string): Promise<ContextScope> {
    const scope = await this.services.scopes.forProject(ownerId, projectId);
    return this.services.scopes.resolve(ownerId, conversationId, scope);
  }

  async scope(command: WorkflowEffectCommand): Promise<ContextScope> {
    const captured =
      command.contextScope ?? (await this.captureScope(command.ownerId, command.projectId, command.conversationId));
    return this.services.scopes.resolve(command.ownerId, command.conversationId, captured);
  }

  async availableFunctions(ownerId: string, scope: ContextScope, names?: string[], conversationId?: string) {
    const conversation = conversationId
      ? await this.services.conversations.getConversation({ userId: ownerId, id: conversationId })
      : undefined;
    if (conversationId && !conversation) throw new AppError(404, 'Conversation not found.');
    const assistant = conversation?.assistantId
      ? await this.requireAssistant(conversation.assistantId, ownerId)
      : undefined;
    const selection = conversation?.tools ?? assistant?.tools ?? names?.map((name) => ({ name }));
    return this.services.registry.resolveForUser(ownerId, selection, conversationId, scope);
  }

  async assertFunctions(ownerId: string, scope: ContextScope, names: string[], conversationId?: string): Promise<void> {
    if (!names.length) return;
    const allowed = await this.availableFunctions(ownerId, scope, names, conversationId);
    const available = new Set(allowed.map((tool) => tool.name));
    for (const name of names) {
      const registration = this.services.registry.findToolForFunction(name);
      if (!available.has(name) || !registration || registration.requiresExplicitSelection || registration.id === 'workflows') {
        throw new AppError(403, 'A workflow function is unavailable in its bound scope.', {
          code: 'workflow_function_unavailable',
        });
      }
    }
  }

  async requireAssistant(assistantId: string, ownerId: string) {
    const assistant = await this.services.assistants.getAssistantForUser(assistantId, ownerId);
    if (!assistant) throw new AppError(404, 'The workflow assistant is unavailable.');
    return assistant;
  }

  async validateNode(ownerId: string, projectId: string | null, node: WorkflowNode): Promise<void> {
    const scope = await this.captureScope(ownerId, projectId ?? undefined);
    if (node.kind === 'tool') {
      await this.assertFunctions(ownerId, scope, [node.function.name]);
      this.assertFixedFunction(node.function.name);
      if (node.accountSlot) await this.boundAccount(node.function.name, ownerId, node.accountSlot);
    }
    if (node.kind === 'device') {
      await this.validateDevice(ownerId, scope, node);
    }
    if (node.kind !== 'agent') return;
    if (node.assistantId) await this.requireAssistant(node.assistantId, ownerId);
    if (node.model && !(await this.services.models.isValidModel(node.model)))
      throw new AppError(422, 'Workflow model unavailable.');
    await this.assertFunctions(ownerId, scope, node.tools ?? []);
  }

  private async validateDevice(ownerId: string, scope: ContextScope, node: Extract<WorkflowNode, { kind: 'device' }>) {
    await this.assertFunctions(ownerId, scope, ['connected_device_invoke_action']);
    const device = await this.services.devices?.getDevice(ownerId, node.deviceId);
    if (!device?.trusted || device.revokedAt || !device.supportedActions?.includes(node.action))
      throw new AppError(422, 'Choose a trusted device and one of its advertised actions.');
  }

  async prepare(command: WorkflowEffectCommand, scope: ContextScope) {
    const input = command.kind === 'device' ? this.deviceCall(command.input) : toolInput.parse(command.input);
    const { name } = input;
    await this.assertFunctions(command.ownerId, scope, [name], command.conversationId);
    this.assertFixedFunction(name);
    const args = await this.prepareArguments(command.ownerId, input);
    const registration = this.services.registry.findToolForFunction(name)!;
    const schema = this.services.registry.getSchemasForFunctionNames([name])[0]?.parameters;
    if (!schema || !this.validator.validate(schema, args))
      throw new AppError(422, 'Arguments do not match the registered function schema.');
    const policy = resolveToolApprovalPolicy(this.services.config, this.services.registry, name, args, scope);
    const display = this.display.buildDisplayArguments({
      rawArguments: args as RunApprovalJsonValue,
      displayPolicy: this.services.registry.getArgumentDisplayPolicyForFunction(name),
    });
    if ((policy?.preview === 'exact' || command.supersedesOccurrenceId) && display.redactions.length) {
      throw new AppError(422, 'An exact approval cannot safely display these arguments.');
    }
    return {
      name,
      args,
      registration: registration.id,
      schema,
      approvalRequired:
        Boolean(command.supersedesOccurrenceId) || input.requireApproval === true || policy?.mode === 'always',
      preview: display.value,
      reviewTarget: {
        registrationId: registration.id,
        accountId: input.accountSlot ?? reviewAccountId(registration.workflowAccountSource?.(name), args),
        deviceId: command.kind === 'device' ? args.deviceId : undefined,
      },
    };
  }

  private async prepareArguments(ownerId: string, input: z.infer<typeof toolInput>) {
    const { name } = input;
    const argumentsToBind = structuredClone(input.arguments);
    if (input.accountSlot) {
      const bound = await this.boundAccount(name, ownerId, input.accountSlot);
      if (argumentsToBind[bound.argument] !== undefined && argumentsToBind[bound.argument] !== bound.id)
        throw new AppError(422, 'The resolved arguments point to a different account or connection.');
      argumentsToBind[bound.argument] = bound.id;
    }
    return record.parse(await this.services.registry.prepareArguments(name, argumentsToBind, ownerId));
  }

  private async boundAccount(name: string, ownerId: string, id: string) {
    const registration = this.services.registry.findToolForFunction(name);
    const bound = await registration?.resolveWorkflowAccount?.(name, ownerId, id);
    if (!bound || bound.id !== id)
      throw new AppError(422, 'This function cannot use the selected account or connection.', {
        code: 'workflow_account_unavailable',
      });
    return bound;
  }

  grantIdentity(ownerId: string, name: string, args: unknown) {
    return this.services.registry.findToolForFunction(name)?.workflowGrantIdentity?.(name, ownerId, record.parse(args));
  }

  private assertFixedFunction(name: string) {
    if (this.services.registry.requiresDurableRunForFunction(name)) {
      throw new AppError(422, 'This function requires a durable GAIA agent Run.', {
        code: 'workflow_durable_function_required',
      });
    }
  }

  private deviceCall(input: Record<string, unknown>): z.infer<typeof toolInput> {
    const { deviceId, action, arguments: payload } = deviceInput.parse(input);
    return { name: 'connected_device_invoke_action', arguments: { deviceId, action, payload }, requireApproval: true };
  }
}

function reviewAccountId(source: string | undefined, args: Record<string, unknown>) {
  const fields: Record<string, string> = {
    'github-installation': 'installationId',
    'mcp-connection': 'id',
    'spotify-account': 'accountId',
  };
  const field = fields[source ?? ''];
  const value = field ? args[field] : undefined;
  return typeof value === 'string' ? value : undefined;
}
