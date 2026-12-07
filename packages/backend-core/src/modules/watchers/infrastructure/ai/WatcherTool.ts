import { inject, injectable } from 'inversify';
import { z } from 'zod';
import { ConfigService } from '@gaia-framework/config';
import { BaseTool } from '../../../../core/infrastructure/ai/tools/base/BaseTool.js';
import type { ToolFunctionSpec } from '../../../../core/infrastructure/ai/tools/base/ToolSpec.js';
import type { FunctionToolSchema } from '../../../../core/domain/models/tools/schemas/FunctionToolSchema.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { ToolExecutionContext } from '../../../../core/domain/models/tools/ToolExecutionContext.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { ToolExecutionFailure } from '../../../../core/infrastructure/ai/tools/executors/ToolExecutionFailure.js';
import { WatcherDefinitionError } from '../../domain/WatcherDefinitionError.js';
import type { WatcherCaller, WatcherManagement } from '../../application/WatcherManagement.js';
import { parseWatcherRequest, WatcherInputSchema, WatcherUpdateSchema } from '../../application/WatcherRequest.js';

const byId = z.strictObject({ watcherId: z.string().min(1) });
const edit = byId.extend({ changes: WatcherUpdateSchema });

function caller(userId: string, conversationId?: string, context?: ToolExecutionContext): WatcherCaller {
  if (context && (context.userId !== userId || context.conversation?.id && context.conversation.id !== conversationId)) {
    throw new AppError(403, 'Watcher invocation context is inconsistent.');
  }

  return { conversationId, contextScope: context?.contextScope, selectedFunctions: context?.selectedFunctionNames ?? [] };
}

async function submitDefinition<T>(submit: () => Promise<T>): Promise<T> {
  try {
    return await submit();
  } catch (error) {
    if (error instanceof WatcherDefinitionError) {
      throw new ToolExecutionFailure(error.code ?? 'invalid_watcher', true, 'not_executed', error.message, { cause: error });
    }

    throw error;
  }
}

function functionSchema(name: string, description: string, input: z.ZodType): FunctionToolSchema {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(input, { io: 'input', unrepresentable: 'any' });

  return { name, description, parameters: parameters as FunctionToolSchema['parameters'] };
}

const schemas = {
  create: functionSchema('create_watcher',
    'Save a standing observation. Choose the relevant function from this conversation’s available tools, or use the one the user specifies. Bind exact resource arguments. Use device_rule for an advertised native event and its effects; use device_event for an AI evaluation or readings window. Use an ordinary scheduled task for an unconditional briefing.', WatcherInputSchema),
  list: functionSchema('list_watchers', 'List the user’s watchers and device rules.', z.strictObject({})),
  get: functionSchema('get_watcher', 'Read the current source, schedule and state of one watcher.', byId),
  update: functionSchema('update_watcher', 'Change the specified fields of a watcher.', edit),
  pause: functionSchema('pause_watcher', 'Pause future watcher checks.', byId),
  resume: functionSchema('resume_watcher', 'Resume this watcher using its saved source and effects.', byId),
  remove: functionSchema('delete_watcher', 'Delete a watcher the user no longer needs.', byId),
  history: functionSchema('list_watcher_checks', 'Inspect recent checks, outcomes and deliveries.', byId),
};

@injectable()
export class WatcherTool extends BaseTool {
  id = 'watchers';
  description = 'Manage standing observations and inspect their decisions.';

  constructor(
    @inject(Symbol.for('WatcherManagementService')) private readonly watchers: WatcherManagement,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {
    super();
  }

  getEnabledOverride(): boolean | undefined {
    return this.config.getOptionalBoolean('watchers.enabled') === false ? false : undefined;
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: schemas.create,
        approval: {
          mode: 'allow',
          mandatoryWhen: args => WatcherInputSchema.safeParse(args).data?.observe.kind === 'device_rule',
          approvalCategory: 'connected_device_automation',
          summary: 'Create this connected-device automation',
        },
        handler: (args, userId, conversationId, context) => submitDefinition(() =>
          this.watchers.create(userId, parseWatcherRequest(WatcherInputSchema, args), conversationId, caller(userId, conversationId, context))),
      },
      {
        schema: schemas.update,
        approval: { mode: 'always', approvalCategory: 'automation', summary: 'Update this standing automation' },
        handler: (args, userId, conversationId, context) => submitDefinition(() => {
          const { watcherId, changes } = parseWatcherRequest(edit, args);

          return this.watchers.update(userId, watcherId, changes, caller(userId, conversationId, context));
        }),
      },
      { schema: schemas.list, handler: (_args, userId, conversationId, context) => this.watchers.list(userId, caller(userId, conversationId, context)) },
      { schema: schemas.get, handler: (args, userId, conversationId, context) =>
          this.watchers.get(userId, parseWatcherRequest(byId, args).watcherId, caller(userId, conversationId, context)) },
      { schema: schemas.history, handler: (args, userId, conversationId, context) =>
          this.watchers.history(userId, parseWatcherRequest(byId, args).watcherId, caller(userId, conversationId, context)) },
      { schema: schemas.pause, handler: (args, userId, conversationId, context) =>
          this.watchers.pause(userId, parseWatcherRequest(byId, args).watcherId, caller(userId, conversationId, context)) },
      {
        schema: schemas.resume,
        approval: { mode: 'always', approvalCategory: 'automation', summary: 'Re-enable this standing automation' },
        handler: (args, userId, conversationId, context) =>
          this.watchers.resume(userId, parseWatcherRequest(byId, args).watcherId, caller(userId, conversationId, context)),
      },
      {
        schema: schemas.remove,
        handler: async (args, userId, conversationId, context) => {
          const { watcherId } = parseWatcherRequest(byId, args);

          await this.watchers.remove(userId, watcherId, caller(userId, conversationId, context));

          return { watcherId, deleted: true };
        },
      },
    ];
  }
}
