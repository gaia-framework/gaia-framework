import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type {
  MaintenanceTask,
  MaintenanceTaskContext,
  MaintenanceTaskResult,
} from '../../../shared/runtime/maintenance/MaintenanceTask.js';
import CoreTypes from '../di/types.js';
import type { ACIRuntimeExecutor } from '../ai/tools/implementations/runtime/executors/ACIRuntimeExecutor.js';
import type { DockerRuntimeExecutor } from '../ai/tools/implementations/runtime/executors/DockerRuntimeExecutor.js';

@injectable()
export class RuntimeResourceCleanupMaintenanceTask implements MaintenanceTask {
  readonly name = 'runtime.resource-cleanup';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.DockerRuntimeExecutor) private readonly docker: DockerRuntimeExecutor,
    @inject(CoreTypes.ACIRuntimeExecutor) private readonly aci: ACIRuntimeExecutor,
  ) {}

  get enabled(): boolean {
    return this.config.getBoolean('runtimeExecutor.enabled');
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    context.abortSignal?.throwIfAborted();
    const backend = this.config.getString('runtimeExecutor.mode') === 'aci' ? this.aci : this.docker;
    await backend.reconcileStaleExecutions();
    return { summary: 'Reconciled stale runtime execution resources' };
  }
}
