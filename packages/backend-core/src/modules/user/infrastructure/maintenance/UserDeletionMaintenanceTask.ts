import { inject, injectable, optional } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { MaintenanceTask, MaintenanceTaskContext, MaintenanceTaskResult } from '../../../../shared/runtime/maintenance/MaintenanceTask.js';
import { UserRepository } from '../../domain/ports/repositories/UserRepository.js';
import UserTypes from '../di/types.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { GoogleIntegrationService } from '../../../../shared/integrations/google/GoogleIntegrationService.js';

@injectable()
export class UserDeletionMaintenanceTask implements MaintenanceTask {
  readonly name = 'users.deletion';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(UserTypes.UserRepository) private readonly userRepository: UserRepository,
    @inject(SharedTypes.GoogleIntegrationService) @optional() private readonly googleIntegrations?: GoogleIntegrationService,
  ) {}

  get enabled(): boolean {
    return true;
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    const batchSize = this.configService.getOptionalNumber('auth.accountDeletion.purgeBatchSize') ?? 100;

    const candidates = await this.userRepository.findUsersPendingDeletionBefore(context.now, batchSize);

    let purgedUsers = 0;
    let failedUsers = 0;

    for (const user of candidates) {
      context.abortSignal?.throwIfAborted();

      try {
        await this.googleIntegrations?.disconnectAll(user.id);
        context.abortSignal?.throwIfAborted();
        await this.userRepository.purgeAndDeleteUser(user.id);

        purgedUsers += 1;
      } catch {
        context.abortSignal?.throwIfAborted();
        failedUsers += 1;

        await this.deferFailedDeletion(user.id, context);

        this.loggerService.warn('[UserDeletionMaintenanceTask] Account purge deferred for retry', {
          userId: user.id,
        });
      }
    }

    this.loggerService.debug('[UserDeletionMaintenanceTask] Completed user deletion pass', {
      trigger: context.trigger,
      now: context.now.toISOString(),
      purgedUsers,
      failedUsers,
    });

    return {
      summary: 'Completed recoverable account purge pass',
      details: { purgedUsers, failedUsers },
    };
  }

  private async deferFailedDeletion(userId: string, context: MaintenanceTaskContext): Promise<void> {
    try {
      await this.userRepository.deferUserDeletion(userId, new Date(context.now.getTime() + 60 * 60 * 1000));
    } catch {
      context.abortSignal?.throwIfAborted();
      this.loggerService.warn('[UserDeletionMaintenanceTask] Could not persist account purge retry time', { userId });
    }

    context.abortSignal?.throwIfAborted();
  }
}
