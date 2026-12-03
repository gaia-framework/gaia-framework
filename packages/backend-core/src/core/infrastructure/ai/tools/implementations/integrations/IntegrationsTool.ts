import { inject, injectable } from "inversify";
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
    @inject(CoreTypes.IntegrationToolService) private readonly integrationService: IntegrationToolService
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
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
