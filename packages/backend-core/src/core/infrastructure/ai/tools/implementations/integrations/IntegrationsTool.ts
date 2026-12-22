import type { DeskAssistance } from '../../../../../../shared/integrations/DeskAssistance.js';
import type { CognitiveMemoryStore } from '../../../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { deskTools, requirePrivateDeskRun } from './DeskTools.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import { privateDeskProposal, type DeskPreparation } from '../../../../../../shared/integrations/DeskPreparation.js';
import { inject, injectable, optional } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { IntegrationToolService } from "./IntegrationToolService.js";
import { integrationsToolSchemas } from "./schemas.js";

@injectable()
export class IntegrationsTool extends BaseTool {
  id: string = "integrations";
  description: string = "Integration management tool";

  constructor(
    @inject(CoreTypes.IntegrationToolService) private readonly integrationService: IntegrationToolService,
    @inject(SharedTypes.DeskPreparation) @optional() private readonly desk?: DeskPreparation,
    @inject(SharedTypes.DeskAssistance) @optional() private readonly assistant?: DeskAssistance,
    @inject(CoreTypes.CognitiveMemoryStore) @optional() private readonly privacy?: Pick<CognitiveMemoryStore, 'privateChat'>,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    const preparation: ToolFunctionSpec[] = this.desk ? [{
      schema: integrationsToolSchemas.prepare_desk_item,
      argumentDisplay: {
        fields: {
          body: { visibility: 'secret' },
          replySubject: { visibility: 'secret' },
          replyBody: { visibility: 'secret' },
          email: { visibility: 'secret' },
          recipientName: { visibility: 'secret' },
          title: { visibility: 'secret' },
        },
      },
      handler: async (args, userId, conversationId, context) => {
        const conversation = await requirePrivateDeskRun(this.privacy, userId, conversationId, context);

        const proposal = privateDeskProposal.safeParse(args);
        if (!proposal.success)
          return { status: 'needs_input', message: 'No item created. Ask for any missing name, address or message text. Do not invent content.' };
        const input = proposal.data;
        if (input.kind === 'contact' && !input.email)
          return { status: 'needs_input', message: 'Ask for the exact email address. Do not infer it.' };

        try {
          const result = await this.desk!.propose(userId, conversation, input);
          await requirePrivateDeskRun(this.privacy, userId, conversation, context);

          return result;
        } catch (error) {
          if (input.recipientName && error instanceof AppError && [403, 404, 409, 422].includes(error.statusCode))
            return { status: 'needs_input', message: 'Select the contact and exact address in Personal desk. No draft was created.' };
          throw error;
        }
      },
    }] : [];

    return [
      ...preparation,
      ...(this.assistant && this.privacy ? deskTools(this.assistant, this.privacy) : []),
      {
        schema: integrationsToolSchemas.set_primary_integration_account,
        handler: async (args: any, userId: string) =>
          this.integrationService.setPrimaryAccount(userId, args.provider, args.accountId, args.service),
      },
      {
        schema: integrationsToolSchemas.list_integrations,
        handler: async (args: any, userId: string) =>
          this.integrationService.listIntegrations(userId, args.provider),
      },
      {
        schema: integrationsToolSchemas.remove_integration,
        handler: async (args: any, userId: string) =>
          this.integrationService.removeAccount(userId, args.provider, args.accountId),
      },
    ];
  }
}
