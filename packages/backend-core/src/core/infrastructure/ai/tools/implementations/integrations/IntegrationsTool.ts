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
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    const preparation: ToolFunctionSpec[] = this.desk ? [{
      schema: integrationsToolSchemas.prepare_desk_item,
      argumentDisplay: {
        fields: {
          body: { visibility: 'secret' },
          email: { visibility: 'secret' },
          title: { visibility: 'secret' },
        },
      },
      handler: async (args, userId, conversationId, context) => {
        if (!context?.runId || context.userId !== userId || !conversationId || context.workflowOperationId
          || context.contextScope?.fresh || context.contextScope?.mode === 'project-only')
          throw new Error('Open your private desk to prepare this item.');
        context.abortSignal?.throwIfAborted();

        const proposal = privateDeskProposal.safeParse(args);
        if (!proposal.success)
          return { status: 'needs_input', message: 'No item created. Check the name, address and plain text with the user.' };
        const input = proposal.data;
        if (input.kind === 'document' && !input.body?.trim())
          return { status: 'needs_input', message: 'Include the requested document text in body. Ask if the text is missing.' };
        if (input.kind === 'contact' && !input.email)
          return { status: 'needs_input', message: 'Ask for the exact email address. Do not infer it.' };

        return this.desk!.propose(userId, conversationId, input);
      },
    }] : [];

    return [
      ...preparation,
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
