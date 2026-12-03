import { inject, injectable } from 'inversify';
import CoreTypes from '../di/types.js';
import type { MaintenanceTask, MaintenanceTaskContext } from '../../../shared/runtime/maintenance/MaintenanceTask.js';
import { VoiceMaintenanceService } from '../../application/services/voice/session/VoiceMaintenanceService.js';

@injectable()
export class VoiceMaintenanceTask implements MaintenanceTask {
  readonly name = 'voice.recovery';
  readonly enabled = true; // Disabling new admissions must not disable recovery of accepted tasks.
  readonly intervalMs = 15_000;

  constructor(@inject(CoreTypes.VoiceMaintenanceService) private readonly service: VoiceMaintenanceService) {}

  async run(context: MaintenanceTaskContext) {
    return {
      summary: 'Voice session and accepted task recovery',
      details: await this.service.recover(context.now.getTime(), context.abortSignal)
    };
  }
}
