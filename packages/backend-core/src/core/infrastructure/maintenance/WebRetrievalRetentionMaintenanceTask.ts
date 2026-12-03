import { inject, injectable } from 'inversify';
import type { WebRetrievalRepository } from '../../domain/ports/repositories/web/WebRetrievalRepository.js';
import type { MaintenanceTask, MaintenanceTaskContext, MaintenanceTaskResult } from '../../../shared/runtime/maintenance/MaintenanceTask.js';
import CoreTypes from '../di/types.js';

@injectable()
export class WebRetrievalRetentionMaintenanceTask implements MaintenanceTask {
  readonly name = 'web.retention';
  readonly enabled = true;

  constructor(@inject(CoreTypes.WebRetrievalRepository) private readonly repository: WebRetrievalRepository) {}

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    context.abortSignal?.throwIfAborted();

    const deletedCaptures = await this.repository.pruneExpired(context.now, 100);

    return { summary: 'Pruned expired unreferenced web evidence', details: { deletedCaptures } };
  }
}
