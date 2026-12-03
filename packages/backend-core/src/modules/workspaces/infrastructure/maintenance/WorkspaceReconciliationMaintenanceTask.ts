import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { MaintenanceTask, MaintenanceTaskContext, MaintenanceTaskResult } from '../../../../shared/runtime/maintenance/MaintenanceTask.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { SharedTypes } from '../../../../shared/di/types.js';

@injectable()
export class WorkspaceReconciliationMaintenanceTask implements MaintenanceTask {
  readonly name = 'workspace.reconciliation';

  constructor(
    @inject(SharedTypes.ConfigService) private readonly config: ConfigService,
    @inject(SharedTypes.WorkspaceRunAppService) private readonly workspaces: WorkspaceRunAppService,
  ) {}

  get enabled(): boolean {
    return this.config.getOptionalBoolean('workspace-executor.durable.enabled') ?? false;
  }

  get intervalMs(): number {
    return this.config.getOptionalNumber('workspace-executor.durable.reconciliationIntervalMs') ?? 30_000;
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    await this.workspaces.reconcileDurableRuns?.(context.abortSignal);
    return { summary: 'Reconciled durable workspace compute; retained files were not deleted' };
  }
}
