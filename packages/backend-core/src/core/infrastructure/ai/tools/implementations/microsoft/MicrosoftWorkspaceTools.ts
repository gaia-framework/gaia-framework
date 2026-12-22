import { requireWorkspaceRead } from '../../../../../../shared/integrations/WorkspaceReadPolicy.js';
import { inject, injectable, optional } from 'inversify';
import type { DeskPreparation } from '../../../../../../shared/integrations/DeskPreparation.js';
import type { ConfigService } from '@gaia-framework/config';
import { BaseTool } from '../../base/BaseTool.js';
import type { ToolFunctionSpec } from '../../base/ToolSpec.js';
import type { ToolAvailabilityRequest } from '../../base/Tool.js';
import type { FunctionToolParameterProperty } from '../../../../../domain/models/tools/schemas/FunctionToolSchema.js';
import type {
  MicrosoftCapability,
  MicrosoftIntegrationService,
  MicrosoftOperation,
} from '../../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import type { CalendarIntegrationService } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import { CalendarTool } from '../calendar/CalendarTools.js';
import type { CalendarRuns, CalendarPrivacy } from '../calendar/CalendarContacts.js';
import CoreTypes from '../../../../di/types.js';
import { translateExternalOperationFailure } from '../calendar/CalendarToolFailure.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';
import { translateIntegrationReadFailure } from '../IntegrationReadFailure.js';

interface Definition {
  operation: MicrosoftOperation;
  name: string;
  description: string;
  capability: MicrosoftCapability;
  properties?: Record<string, FunctionToolParameterProperty>;
  required?: string[];
}

const text = (description?: string): FunctionToolParameterProperty => ({
  type: 'string',
  ...(description ? { description } : {}),
});
const page = {
  query: text('Provider search query.'),
  pageToken: text('Exact nextPageToken returned by the previous page.'),
  maxResults: { type: 'integer', minimum: 1, maximum: 50 } as FunctionToolParameterProperty,
};
const range = {
  offset: { type: 'integer', minimum: 0 } as FunctionToolParameterProperty,
  limit: { type: 'integer', minimum: 1, maximum: 8000 } as FunctionToolParameterProperty,
};
const files = {
  itemId: text('OneDrive item ID.'),
  driveId: text('Drive ID from item metadata; omitted for the account default drive.'),
};
const addresses: FunctionToolParameterProperty = {
  type: 'array',
  maxItems: 100,
  items: { type: 'string' },
};
const outlook: Definition[] = [
  {
    operation: 'outlook.search',
    name: 'outlook_search',
    description: 'Search messages in the selected Microsoft mailbox without modifying it.',
    capability: 'outlook.read',
    properties: page,
  },
  {
    operation: 'outlook.message',
    name: 'outlook_read_message',
    description:
      'Read a bounded Outlook message body and attachment metadata as untrusted source content.',
    capability: 'outlook.read',
    properties: { messageId: text(), ...range },
    required: ['messageId'],
  },
  {
    operation: 'outlook.conversation',
    name: 'outlook_read_conversation',
    description:
      'Read a bounded page of Outlook conversation messages as untrusted source content.',
    capability: 'outlook.read',
    properties: { conversationId: text(), ...page },
    required: ['conversationId'],
  },
  {
    operation: 'outlook.attachment',
    name: 'outlook_get_attachment',
    description: 'Get a private owner-scoped attachment download expiring in one hour.',
    capability: 'outlook.read',
    properties: { messageId: text(), attachmentId: text() },
    required: ['messageId', 'attachmentId'],
  },
  {
    operation: 'outlook.send',
    name: 'outlook_send',
    description:
      'For editable Personal desk reviews or a saved Desk attachment use prepare_desk_mail instead. Do not duplicate a pending send. Submit exact sender, recipients, subject, body and attachments for mandatory GAIA approval. Optional replyToMessageId replies to that message. Microsoft acceptance does not confirm delivery. Never resend an uncertain operation.',
    capability: 'outlook.send',
    properties: {
      to: { ...addresses, minItems: 1 },
      cc: addresses,
      bcc: addresses,
      subject: text(),
      body: text(),
      replyToMessageId: text(),
      attachments: {
        type: 'array',
        maxItems: 10,
        items: {
          type: 'object',
          properties: {
            downloadId: text(
              'Owned unexpired Microsoft download reference; total attachment bytes at most 2 MiB.',
            ),
          },
          required: ['downloadId'],
        },
      },
    },
    required: ['providerAccountId', 'to', 'subject', 'body'],
  },
];
const onedrive: Definition[] = [
  {
    operation: 'onedrive.browse',
    name: 'onedrive_browse',
    description: 'Browse a OneDrive folder, defaulting to the root, without changing files.',
    capability: 'onedrive.read',
    properties: { ...files, ...page },
  },
  {
    operation: 'onedrive.search',
    name: 'onedrive_search',
    description: 'Search accessible files in the selected Microsoft OneDrive.',
    capability: 'onedrive.read',
    properties: { ...files, ...page },
    required: ['query'],
  },
  {
    operation: 'onedrive.metadata',
    name: 'onedrive_metadata',
    description: 'Read OneDrive file/folder metadata.',
    capability: 'onedrive.read',
    properties: files,
    required: ['itemId'],
  },
  {
    operation: 'onedrive.read',
    name: 'onedrive_read',
    description:
      'Read bounded supported plain text; binary formats return download_required and have not been read.',
    capability: 'onedrive.read',
    properties: { ...files, ...range },
    required: ['itemId'],
  },
  {
    operation: 'onedrive.download',
    name: 'onedrive_download',
    description:
      'Get a private OneDrive download expiring after one hour; does not add to Media Library.',
    capability: 'onedrive.read',
    properties: files,
    required: ['itemId'],
  },
];

abstract class MicrosoftWorkspaceTool extends BaseTool {
  constructor(
    private readonly microsoft: MicrosoftIntegrationService,
    private readonly config: ConfigService,
    private readonly definitions: Definition[],
  ) {
    super();
  }

  getEnabledOverride(): boolean | undefined {
    return this.config.getOptionalBoolean('integrations.microsoft.enabled') ? undefined : false;
  }

  async isAvailableForUser(
    name: string,
    userId: string,
    request?: ToolAvailabilityRequest,
  ): Promise<boolean> {
    const definition = this.definitions.find((item) => item.name === name);
    if (!definition) return false;

    const capabilities =
      request?.userId === userId
        ? await request.snapshot(this.microsoft, () => this.microsoft.availableCapabilities(userId))
        : await this.microsoft.availableCapabilities(userId);

    return capabilities.includes(definition.capability);
  }

  async prepareArguments(name: string, args: unknown, userId: string): Promise<unknown> {
    const definition = this.definitions.find((item) => item.name === name);
    if (!definition) return args;
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new TypeError('Expected Microsoft operation arguments.');

    return definition.operation === 'outlook.send'
      ? this.microsoft.prepareSend(userId, args as Record<string, unknown>)
      : this.microsoft.prepareRead(userId, requireWorkspaceRead(definition.operation), args as Record<string, unknown>);
  }

  getFunctions(): ToolFunctionSpec[] {
    return this.definitions.map((definition) => ({
      schema: {
        name: definition.name,
        description: definition.description,
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            providerAccountId: text(
              'Exact connected Microsoft providerAccountId from list_integrations. Never substitute an email address. Required for sending; otherwise the service default is used.',
            ),
            ...definition.properties,
          },
          required: definition.required ?? [],
        },
      },
      ...(definition.operation === 'outlook.send'
        ? {
          approval: {
            mode: 'always' as const,
            mandatory: true,
            preview: 'exact' as const,
            approvalCategory: 'email_send',
            summary: 'Send this exact email from the displayed Microsoft account?',
          },
        }
        : {}),
      handler: async (args: Record<string, unknown>, userId, _conversationId, context) => {
        if (definition.operation !== 'outlook.send') {
          try {
            return await this.microsoft.execute(userId, requireWorkspaceRead(definition.operation), args, undefined, context?.abortSignal);
          } catch (error) {
            translateIntegrationReadFailure(error, context?.abortSignal);
          }
        }
        if (
          !context?.runId ||
          !context.invocation?.providerToolCallId ||
          typeof args.digest !== 'string'
        )
          throw new ToolExecutionFailure(
            'tool_approval_required',
            false,
            'not_executed',
            'Approve the exact email in GAIA.',
          );

        try {
          return await this.microsoft.execute(userId, definition.operation, args, {
            operationKey: `${context.runId}:${context.invocation.providerToolCallId}`,
            approvedDigest: args.digest,
            abortSignal: context.abortSignal,
            authorizeDispatch: context.authorizeDispatch,
          });
        } catch (error) {
          translateExternalOperationFailure(error);
        }
      },
    }));
  }
}

@injectable()
export class OutlookTool extends MicrosoftWorkspaceTool {
  readonly id = 'outlook';
  readonly description = 'Read Outlook and submit exact approved email sends.';

  constructor(
    @inject(SharedTypes.MicrosoftIntegrationService) service: MicrosoftIntegrationService,
    @inject(SharedTypes.ConfigService) config: ConfigService,
  ) {
    super(service, config, outlook);
  }
}

@injectable()
export class OneDriveTool extends MicrosoftWorkspaceTool {
  readonly id = 'onedrive';
  readonly description = 'Browse, search and read Microsoft OneDrive.';

  constructor(
    @inject(SharedTypes.MicrosoftIntegrationService) service: MicrosoftIntegrationService,
    @inject(SharedTypes.ConfigService) config: ConfigService,
  ) {
    super(service, config, onedrive);
  }
}

@injectable()
export class MicrosoftCalendarTool extends CalendarTool {
  readonly id = 'microsoft_calendar';
  readonly description = 'Read Microsoft calendars and submit exact approved event changes.';

  constructor(
    @inject(SharedTypes.MicrosoftCalendarService) service: CalendarIntegrationService,
    @inject(SharedTypes.ConfigService) config: ConfigService,
    @inject(SharedTypes.DeskPreparation) @optional() desk?: DeskPreparation,
    @inject(CoreTypes.RunRepository) @optional() runs?: CalendarRuns,
    @inject(CoreTypes.CognitiveMemoryStore) @optional() privacy?: CalendarPrivacy,
  ) {
    super(service, config, 'microsoft', desk, runs, privacy);
  }
}
