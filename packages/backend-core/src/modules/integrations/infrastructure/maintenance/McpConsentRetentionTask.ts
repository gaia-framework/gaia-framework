import { inject, injectable } from "inversify";
import type { MaintenanceTask, MaintenanceTaskContext } from "../../../../shared/runtime/maintenance/MaintenanceTask.js";
import { IntegrationTypes } from "../di/types.js";
import type { OAuthTempStateDao } from "../persistence/dao/OAuthTempStateDao.js";

@injectable()
export class McpConsentRetentionTask implements MaintenanceTask {
  readonly name = "integrations.mcp-consent-retention";
  readonly enabled = true;
  readonly intervalMs = 60_000;

  constructor(@inject(IntegrationTypes.OAuthTempStateDao) private readonly states: OAuthTempStateDao) {}

  async run(context: MaintenanceTaskContext) {
    context.abortSignal?.throwIfAborted();
    const deleted = await this.states.pruneExpiredMcpStates(context.now, 500);
    return { summary: "Pruned expired MCP consent records", details: { deleted } };
  }
}
