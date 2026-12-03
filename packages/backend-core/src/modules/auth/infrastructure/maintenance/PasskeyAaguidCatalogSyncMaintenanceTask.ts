import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { MaintenanceTask, MaintenanceTaskContext, MaintenanceTaskResult } from '../../../../shared/runtime/maintenance/MaintenanceTask.js';
import AuthTypes from '../di/types.js';
import { PasskeyAaguidCatalogSyncService } from '../../application/services/passkeys/PasskeyAaguidCatalogSyncService.js';

@injectable()
export class PasskeyAaguidCatalogSyncMaintenanceTask implements MaintenanceTask {
  readonly name = 'auth.passkeyMetadataSync';

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(AuthTypes.PasskeyAaguidCatalogSyncService)
    private readonly syncService: PasskeyAaguidCatalogSyncService,
  ) {}

  get enabled(): boolean {
    return this.configService.getOptionalBoolean('maintenance.tasks.auth.passkeyMetadataSync.enabled') ?? true;
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    this.loggerService.debug('[PasskeyAaguidCatalogSyncMaintenanceTask] Starting passkey metadata sync', {
      trigger: context.trigger,
      now: context.now.toISOString(),
    });

    const result = await this.syncService.syncAll({
      abortSignal: context.abortSignal,
    });

    return {
      summary: 'Completed passkey authenticator metadata sync',
      details: {
        trigger: context.trigger,
        upsertedEntries: result.upsertedEntries,
        fetchedMds: result.fetchedMds,
        fetchedConvenience: result.fetchedConvenience,
        skippedMdsByNextUpdate: result.skippedMdsByNextUpdate,
        skippedConvenienceNotModified: result.skippedConvenienceNotModified,
      },
    };
  }
}
